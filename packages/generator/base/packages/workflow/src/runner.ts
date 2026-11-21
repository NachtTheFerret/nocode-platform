import { AsyncLocalStorage } from "node:async_hooks";

import { decode, encode, encodedSize, type Json, storableText } from "./codec";
import type {
  Duration,
  RollbackOptions,
  StepInfo,
  StepOptions,
  TryBlock,
  WaitOptions,
  WorkflowContext,
  WorkflowDb,
} from "./context";
import { MAX_DURATION_MS, toMilliseconds } from "./duration";
import type { ExecutionOutcome, EngineLogger } from "./engine";
import { swallowedStatement, WorkflowError } from "./errors";
import { type FaultPoint, type Faults, SimulatedCrash } from "./faults";
import type { Registry } from "./registry";
import { type ClaimedRun, LeaseLost, type StepRow, type Store } from "./store";
import type { TestTools } from "./test-tools";

/** Stops a replay at a sleep or a wait: nothing stays in memory, a wake-up starts over. */
class Suspend extends Error {}

/** The database or a write failed: the run is left as a dead worker leaves it, not failed. */
class Interrupted extends Error {}

/** What a replay of a step that failed for good throws, as the first execution did. */
export class StepFailedError extends Error {
  constructor(error: unknown) {
    const { name, message } = error as { name?: string; message?: string };
    super(message ?? "The step failed");
    this.name = name ?? "StepFailedError";
  }
}

/**
 * A halt ends the replay and says nothing of the workflow: never a step or run failure. It is
 * also kept on the Execution, as workflow code may catch it.
 */
function isHalt(error: unknown) {
  return (
    error instanceof Suspend ||
    error instanceof LeaseLost ||
    error instanceof Interrupted ||
    error instanceof SimulatedCrash
  );
}

/** What the workflow gets for a step that failed for good: a refusal stays one, as in a request. */
function stepFailure(stored: unknown): Error {
  const { status, message } = stored as { status?: number; message?: string };
  return status === undefined ? new StepFailedError(stored) : new WorkflowError(status, message);
}

/**
 * Refuses a match without a value somewhere. The codec leaves such a key out, as JSON does: the
 * match `{ orderId: undefined }` would become `{}`, which every payload contains, and the wait of
 * one order would be released by the emission of any other.
 */
function assertMatchDefined(value: unknown, path: string) {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    throw new Error(
      `The match of a wait has no value at ${path}: every value of a match must be defined`,
    );
  }
  // A date, as anything with a `toJSON`, is encoded as what that gives.
  if (
    value === null ||
    typeof value !== "object" ||
    typeof (value as { toJSON?: unknown }).toJSON === "function"
  ) {
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    assertMatchDefined(item, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`);
  }
}

function serializeError(error: unknown): Json {
  return error instanceof Error
    ? {
        name: storableText(error.name),
        message: storableText(error.message),
        stack: error.stack === undefined ? null : storableText(error.stack),
        ...(error instanceof WorkflowError && { status: error.status }),
      }
    : { name: "Error", message: storableText(String(error)) };
}

export interface RunnerDeps {
  store: Store;
  registry: Registry;
  faults: Faults | undefined;
  logger: EngineLogger;
  heartbeatMs: number;
  maxOutputBytes: number;
  /** The breakpoints of the test mode, in development only. */
  testTools?: TestTools | undefined;
}

/** What one execution of a run shares between its contexts. */
interface Execution {
  deps: RunnerDeps;
  run: ClaimedRun;
  /** The workflow of the run, which the breakpoints name. */
  slug: string;
  steps: Map<string, StepRow>;
  /** The keys this execution went through: unlike `steps`, it starts empty on a replay. */
  seen: Set<string>;
  /** The undos of the steps done so far, the latest last. A replay builds the list again. */
  undos: PendingUndo[];
  /** The `ctx.try` blocks the replay is in, the innermost last. */
  blocks: Block[];
  /** Once set, the replay is over: whatever the workflow caught, nothing more gets written. */
  halt?: Error;
}

export interface PendingUndo {
  key: string;
  run: (ctx: WorkflowContext) => Promise<unknown>;
}

export interface Block {
  /** Where the undos of this block start, in `Execution.undos`. */
  undosFrom: number;
  /** Whether it is in its `catch`, the only place for a rollback. */
  catching: boolean;
}

/** What is known while the function of a step runs. */
interface RunningStep {
  key: string;
  /** The transaction of its checkpoint, for a transactional step. */
  tx?: WorkflowDb;
  /** What numbers its emissions. A transactional step has none: they roll back with it. */
  emissions?: Map<string, number>;
}

type Failure = { failed: true; error: unknown };

type Settled<T> = { failed: false; value: T } | Failure;

const runningStep = new AsyncLocalStorage<RunningStep>();

/** Ends the replay on a failure of the engine, which says nothing of the workflow. */
function haltOn(execution: Execution, error: unknown): Error {
  const halt = isHalt(error)
    ? (error as Error)
    : new Interrupted("A write of the engine failed", { cause: error });
  execution.halt ??= halt;
  return halt;
}

async function engineCall<T>(execution: Execution, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw haltOn(execution, error);
  }
}

class DurableContext implements WorkflowContext {
  private readonly execution: Execution;
  private readonly store: Store;
  private readonly runId: string;
  private readonly leaseOwner: string;
  private readonly prefix: string;
  /** How many times each event was emitted from this context: what numbers the emissions. */
  private readonly emissions = new Map<string, number>();
  private readonly scopes = new Map<string, DurableContext>();

  constructor(execution: Execution, prefix: string) {
    this.execution = execution;
    this.store = execution.deps.store;
    this.runId = execution.run.id;
    this.leaseOwner = execution.run.leaseOwner;
    this.prefix = prefix;
  }

  get db(): WorkflowDb {
    return runningStep.getStore()?.tx ?? this.store.db;
  }

  /** The same context for the same path: it keeps counting the emissions. */
  scope(path: string): WorkflowContext {
    const existing = this.scopes.get(path);
    if (existing) {
      return existing;
    }
    const created = new DurableContext(this.execution, this.key(path));
    this.scopes.set(path, created);
    return created;
  }

  private key(id: string) {
    return this.prefix ? `${this.prefix}.${id}` : id;
  }

  private assertRunning() {
    if (this.execution.halt) {
      throw this.execution.halt;
    }
  }

  /** `step`, `sleep` and `waitFor` belong to the workflow, not to the function of a step. */
  private assertOutsideStep(method: string) {
    if (runningStep.getStore()) {
      throw new Error(`ctx.${method} cannot be called inside a step`);
    }
  }

  /**
   * The start of `step`, `sleep`, `waitFor` and `try`. A key met twice would silently give back the
   * result of the first: the journal cannot tell a repeated id from a replay, this execution can.
   */
  private enter(method: string, id: string): { key: string; known: StepRow | undefined } {
    this.assertRunning();
    this.assertOutsideStep(method);
    const key = this.key(id);
    const { seen, steps } = this.execution;
    if (seen.has(key)) {
      throw new Error(`The id ${key} is used twice in this run: use ctx.scope in a loop`);
    }
    seen.add(key);
    return { key, known: steps.get(key) };
  }

  private fault(point: FaultPoint, stepKey: string) {
    return engineCall(this.execution, async () => {
      await this.execution.deps.faults?.at({ point, runId: this.runId, stepKey });
    });
  }

  /** A write of the run: in a transaction that first checks the lease. */
  private guarded<T>(work: (tx: WorkflowDb) => Promise<T>) {
    return engineCall(this.execution, () =>
      this.store.transaction(async (tx) => {
        await this.store.guard(tx, this.runId, this.leaseOwner);
        return work(tx);
      }),
    );
  }

  private throwSuspend(): never {
    this.execution.halt = new Suspend();
    throw this.execution.halt;
  }

  private checkedOutput(value: unknown): Json {
    const encoded = encode(value);
    const { maxOutputBytes } = this.execution.deps;
    const size = encodedSize(encoded);
    if (size > maxOutputBytes) {
      throw new Error(
        `The output of the step is ${size} bytes, over the limit of ${maxOutputBytes}`,
      );
    }
    return encoded;
  }

  /** What the journal shows of the input of a step. Only shown: it never makes the step fail. */
  private journalInput({ input }: { input?: () => unknown }): Json | undefined {
    if (!input) {
      return undefined;
    }
    try {
      const encoded = encode(input());
      const size = encodedSize(encoded);
      return size > this.execution.deps.maxOutputBytes ? { tooLarge: size } : encoded;
    } catch (error) {
      return { unavailable: error instanceof Error ? storableText(error.message) : "Unknown" };
    }
  }

  /** Runs the function of a step and checks its output. Only a halt is thrown from here. */
  private async callFunction(
    step: RunningStep,
    info: StepInfo,
    fn: (info: StepInfo) => Promise<unknown>,
  ): Promise<Settled<Json>> {
    try {
      const value = await runningStep.run(step, () => fn(info));
      this.assertRunning();
      return { failed: false, value: this.checkedOutput(value) };
    } catch (error) {
      if (isHalt(error)) {
        throw error;
      }
      return { failed: true, error };
    }
  }

  /** Leaves `execution.steps` to the caller: this transaction can still roll back. */
  private async writeCheckpoint(
    tx: WorkflowDb,
    key: string,
    attempts: number,
    encoded: Json,
    {
      startedWithTransaction = false,
      input,
    }: { startedWithTransaction?: boolean; input?: Json } = {},
  ) {
    const row = await this.store.writeStep(tx, this.runId, key, {
      status: "completed",
      attempts,
      output: encoded,
      error: null,
      startedWithTransaction,
      input,
    });
    await this.fault("before-commit", key);
    return row;
  }

  async step<T>(
    id: string,
    fn: (info: StepInfo) => Promise<T>,
    options: StepOptions<T> = {},
  ): Promise<T> {
    const { key, known } = this.enter("step", id);
    if (known?.status === "completed") {
      return this.completed(key, known.output, options);
    }
    if (known?.status === "skipped") {
      return decode(known.output) as T;
    }
    if (known?.status === "failed") {
      throw stepFailure(known.error);
    }
    const info = {
      idempotencyKey: `${this.runId}:${key}`,
      attempt: (known?.attempts ?? 0) + 1,
    };
    const input = this.journalInput(options);
    if (this.execution.deps.testTools?.stopsAt(this.runId, this.execution.slug, key)) {
      // Before its function: the journal shows what the step is about to work on.
      await this.guarded((tx) => this.store.pause(tx, this.runId, key, input));
      return this.throwSuspend();
    }
    const result = await (options.transactional
      ? this.attemptInTransaction(key, info, fn, input)
      : this.attempt(key, info, fn, input));
    if (result.failed) {
      return this.handleFailure(key, info.attempt, options, result.error, input);
    }
    const row = result.value;
    this.execution.steps.set(key, row);
    await this.fault("after-checkpoint", key);
    // `row.output` is what Postgres stored: a first execution sees what its replays will.
    return this.completed(key, row.output, options);
  }

  /** What a completed step gives. On a replay too, it puts its undo back on the list. */
  private completed<T>(key: string, stored: unknown, { undo }: StepOptions<T>): T {
    const output = decode(stored) as T;
    if (undo) {
      this.execution.undos.push({ key, run: (ctx) => undo(ctx, output) });
    }
    return output;
  }

  /** At least once: the function runs outside of any transaction, then its result is recorded. */
  private async attempt(
    key: string,
    info: StepInfo,
    fn: (info: StepInfo) => Promise<unknown>,
    input: Json | undefined,
  ): Promise<Settled<StepRow>> {
    // For the journal, and to check the lease before the effect: the transactional variant has
    // nothing to show before its commit.
    await this.guarded((tx) =>
      this.store.writeStep(tx, this.runId, key, { status: "running", input }),
    );

    const result = await this.callFunction({ key, emissions: new Map() }, info, fn);
    if (result.failed) {
      return result;
    }

    await this.fault("before-checkpoint", key);
    const row = await this.guarded((tx) =>
      this.writeCheckpoint(tx, key, info.attempt, result.value),
    );
    return { failed: false, value: row };
  }

  /** Exactly once: the function, its writes, its emissions and the checkpoint commit together. */
  private async attemptInTransaction(
    key: string,
    info: StepInfo,
    fn: (info: StepInfo) => Promise<unknown>,
    input: Json | undefined,
  ): Promise<Settled<StepRow>> {
    // What the function threw, told apart from a failure of the checkpoint or of the commit.
    let failure: Failure | undefined;
    try {
      const row = await this.store.transaction(async (tx) => {
        const result = await this.callFunction({ key, tx }, info, fn);
        if (result.failed) {
          failure = result;
          throw result.error;
        }
        await this.fault("before-checkpoint", key);
        // Only now: held during the function, its lock would stop the heartbeat (see Store.guard).
        await this.store.guard(tx, this.runId, this.leaseOwner);
        return this.writeCheckpoint(tx, key, info.attempt, result.value, {
          startedWithTransaction: true,
          input,
        });
      });
      return { failed: false, value: row };
    } catch (error) {
      if (failure) {
        return failure;
      }
      const swallowed = swallowedStatement(error);
      if (swallowed) {
        return { failed: true, error: swallowed };
      }
      throw haltOn(this.execution, error);
    }
  }

  private async handleFailure<T>(
    key: string,
    attempts: number,
    options: StepOptions<T>,
    thrown: unknown,
    input: Json | undefined,
  ): Promise<T> {
    // The function of a step may have wrapped a halt in an error of its own, and hidden it.
    this.assertRunning();
    const error = serializeError(thrown);

    if (attempts < (options.attempts ?? 1)) {
      // A retry is a sleep: the run is only claimed again when this is due, which is what spaces
      // the attempts. Doubled each time, but no further than Postgres can add to a date.
      const wakeInMs = Math.min(
        toMilliseconds(options.backoff ?? "1s") * 2 ** (attempts - 1),
        MAX_DURATION_MS,
      );
      await this.guarded(async (tx) => {
        await this.store.writeStep(tx, this.runId, key, {
          status: "pending",
          attempts,
          error,
          wakeInMs,
          input,
        });
        await this.store.suspend(tx, this.runId, "sleeping", key);
      });
      return this.throwSuspend();
    }

    if (options.onFailure?.action === "skip") {
      // Outside `guarded`: a value the codec refuses is a failure of the workflow.
      const output = this.checkedOutput(options.onFailure.value);
      const row = await this.guarded((tx) =>
        this.store.writeStep(tx, this.runId, key, {
          status: "skipped",
          attempts,
          output,
          error,
          input,
        }),
      );
      this.execution.steps.set(key, row);
      return decode(row.output) as T;
    }

    const row = await this.guarded((tx) =>
      this.store.writeStep(tx, this.runId, key, { status: "failed", attempts, error, input }),
    );
    this.execution.steps.set(key, row);
    throw stepFailure(error);
  }

  /** Lets only a failure of the workflow through as a value: a pause or a crash stays a throw. */
  private async settle<T>(work: () => Promise<T>): Promise<Settled<T>> {
    try {
      const value = await work();
      this.assertRunning();
      return { failed: false, value };
    } catch (error) {
      this.assertRunning();
      return { failed: true, error };
    }
  }

  /**
   * Not a JavaScript `finally`: the halt of a pause would go through it, and the block would run
   * at each pause. A replay comes back here, and finds what `catch` and `finally` did memoized.
   */
  async try<T>(id: string, block: TryBlock<T>): Promise<T> {
    this.enter("try", id);
    const { blocks, undos } = this.execution;
    const current: Block = { undosFrom: undos.length, catching: false };
    blocks.push(current);
    const { catch: handle } = block;
    let result: Settled<T>;
    try {
      result = await this.settle(() => block.steps(this.scope(`${id}.try`)));
      if (result.failed && handle) {
        const { error } = result;
        current.catching = true;
        result = await this.settle(() => handle(this.scope(`${id}.catch`), error));
      }
    } finally {
      blocks.pop();
    }
    await block.finally?.(this.scope(`${id}.finally`));
    if (result.failed) {
      throw result.error;
    }
    return result.value;
  }

  async rollback({ scope = "block" }: RollbackOptions = {}): Promise<void> {
    this.assertRunning();
    this.assertOutsideStep("rollback");
    const block = this.execution.blocks.at(-1);
    if (!block?.catching) {
      throw new Error("ctx.rollback belongs in the catch of a ctx.try");
    }
    await this.undoFrom(scope === "run" ? 0 : block.undosFrom);
  }

  /** The latest first. An undo that fails stops nothing: only a halt comes out of here. */
  async undoFrom(index: number) {
    const { undos } = this.execution;
    // Taken off first, as the steps of an undo put their own undos on the list: never run, these
    // are dropped after.
    const pending = undos.splice(index);
    for (const undo of pending.toReversed()) {
      await this.undo(undo);
    }
    undos.splice(index);
  }

  /** Its row says that it is over: a rollback, or a replay of one, does not come back to it. */
  private async undo({ key, run }: PendingUndo) {
    const undoKey = `undo:${key}`;
    if (this.execution.steps.has(undoKey)) {
      return;
    }
    const result = await this.settle(() => run(new DurableContext(this.execution, undoKey)));
    if (result.failed) {
      this.execution.deps.logger.warn(
        { err: result.error, runId: this.runId, stepKey: key },
        "A step could not be undone",
      );
    }
    await this.guarded((tx) =>
      this.store.writeStep(tx, this.runId, undoKey, {
        attempts: 1,
        ...(result.failed
          ? { status: "failed" as const, error: serializeError(result.error) }
          : { status: "completed" as const }),
      }),
    );
  }

  async sleep(id: string, duration: Duration): Promise<void> {
    const { key, known } = this.enter("sleep", id);
    if (known?.status === "completed") {
      return;
    }
    if (known) {
      // The run was only claimed once this was due, so this normally ends the sleep. Postgres has
      // the last word: if it says no, the run goes back to sleep until the same time.
      const finished = await this.guarded((tx) => this.store.finishIfDue(tx, this.runId, key));
      if (finished) {
        this.execution.steps.set(key, finished);
        return;
      }
    }
    // Outside `guarded`: an invalid duration is a failure of the workflow, not of the engine.
    const wakeInMs = toMilliseconds(duration);
    await this.fault("before-suspend", key);
    await this.guarded(async (tx) => {
      if (!known) {
        await this.store.writeStep(tx, this.runId, key, {
          kind: "sleep",
          status: "pending",
          wakeInMs,
        });
      }
      await this.store.suspend(tx, this.runId, "sleeping", key);
    });
    return this.throwSuspend();
  }

  async waitFor<T>(id: string, event: string, options: WaitOptions): Promise<T | null> {
    const { key, known } = this.enter("waitFor", id);
    if (known?.status === "completed") {
      return decode(known.output) as T | null;
    }

    if (!known) {
      // Before any guarded write: what throws inside one halts the run. An undeclared event or a
      // match the codec refuses, or that has no value somewhere, must fail the workflow instead.
      this.execution.deps.registry.requireEvent(event);
      const timeoutMs = toMilliseconds(options.timeout);
      if (options.match) {
        assertMatchDefined(options.match, "match");
      }
      // Encoded as the payloads are, since `@>` compares what is stored.
      const match = options.match && encode(options.match);
      // Committed before looking for an emission: one that comes after the look finds the wait.
      await this.guarded((tx) =>
        this.store.registerWait(tx, this.runId, key, { event, match, timeoutMs }),
      );
      await this.fault("wait-registered", key);
    }

    // One transaction: a release between the look and the suspension would find the run still
    // `running`, not wake it, and leave it suspended until the timeout.
    const settled = await this.guarded(async (tx) => {
      const row = await this.store.settleWait(tx, this.runId, key);
      if (!row) {
        await this.fault("before-suspend", key);
        await this.store.suspend(tx, this.runId, "waiting", key);
      }
      return row;
    });
    if (!settled) {
      return this.throwSuspend();
    }
    this.execution.steps.set(key, settled);
    return decode(settled.output) as T | null;
  }

  async emit(event: string, payload: unknown): Promise<void> {
    this.assertRunning();
    const encoded = this.execution.deps.registry.encodePayload(event, payload);
    const step = runningStep.getStore();

    if (step?.tx) {
      // It commits, or rolls back, with its step: nothing to remember.
      await this.store.insertOccurrence(step.tx, event, encoded, {
        runId: this.runId,
        stepKey: step.key,
      });
      return;
    }

    // Numbered inside what is replayed as a whole: a step that is not run again on a replay
    // would otherwise shift the numbers of the emissions after it.
    const ranks = step?.emissions ?? this.emissions;
    const rank = ranks.get(event) ?? 0;
    ranks.set(event, rank + 1);
    const key = step ? `${step.key}.emit:${event}#${rank}` : this.key(`emit:${event}#${rank}`);
    if (this.execution.steps.get(key)?.status === "completed") {
      return;
    }
    const row = await this.guarded(async (tx) => {
      await this.store.insertOccurrence(tx, event, encoded, { runId: this.runId, stepKey: key });
      return this.store.writeStep(tx, this.runId, key, { status: "completed", attempts: 1 });
    });
    this.execution.steps.set(key, row);
  }
}

function outcomeOf(execution: Execution, halt: Error): ExecutionOutcome {
  if (halt instanceof Suspend) {
    return "suspended";
  }
  if (halt instanceof LeaseLost) {
    return "lease-lost";
  }
  if (halt instanceof Interrupted) {
    execution.deps.logger.warn(
      { err: halt.cause, runId: execution.run.id },
      "The execution of a run was interrupted",
    );
  }
  return "crashed";
}

async function recordEnd(
  execution: Execution,
  write: () => Promise<boolean>,
  outcome: ExecutionOutcome,
): Promise<ExecutionOutcome> {
  try {
    return (await write()) ? outcome : "lease-lost";
  } catch (error) {
    return outcomeOf(execution, haltOn(execution, error));
  }
}

/**
 * Claims a run and replays it as far as it can go. Never throws for what the workflow does.
 * `dueAt` comes with a wake-up: see `Store.claim`.
 */
export async function executeRun(
  deps: RunnerDeps,
  runId: string,
  dueAt?: string,
): Promise<ExecutionOutcome> {
  const { store, registry, logger, faults, heartbeatMs } = deps;

  // Before the claim: a worker without this version's code must leave the run due for another
  // one.
  const identity = await store.workflowOf(runId);
  if (!identity) {
    return "not-claimed";
  }
  const workflow = registry.workflow(identity.slug, identity.version);
  if (!workflow) {
    logger.warn({ runId, ...identity }, "No code for this version of the workflow here");
    return "not-claimed";
  }
  const run = await store.claim(runId, dueAt);
  if (!run) {
    return "not-claimed";
  }

  const execution: Execution = {
    deps,
    run,
    slug: identity.slug,
    steps: new Map(),
    seen: new Set(),
    undos: [],
    blocks: [],
  };
  const context = new DurableContext(execution, "");
  const heartbeat = setInterval(() => {
    store.renewLease(runId, run.leaseOwner).then(
      (held) => {
        if (!held) {
          execution.halt ??= new LeaseLost();
        }
      },
      (error: unknown) => logger.warn({ err: error, runId }, "A lease could not be renewed"),
    );
  }, heartbeatMs);

  try {
    await engineCall(execution, async () => {
      await faults?.at({ point: "after-claim", runId });
      for (const step of await store.loadSteps(runId)) {
        execution.steps.set(step.stepKey, step);
      }
    });
    const input = workflow.input.parse(decode(run.input));
    const output = encode(await workflow.run(context, input as never));
    if (execution.halt) {
      return outcomeOf(execution, execution.halt);
    }
    return await recordEnd(
      execution,
      () => store.completeRun(runId, run.leaseOwner, output),
      "completed",
    );
  } catch (error) {
    // Only a failure undoes anything: after a pause or a crash, the run resumes.
    if (!execution.halt && workflow.rollbackOnFailure) {
      // Only a halt can come out of this, and the execution has kept it.
      await context.undoFrom(0).catch(() => undefined);
    }
    if (execution.halt) {
      return outcomeOf(execution, execution.halt);
    }
    return await recordEnd(
      execution,
      () => store.failRun(runId, run.leaseOwner, serializeError(error)),
      "failed",
    );
  } finally {
    clearInterval(heartbeat);
  }
}
