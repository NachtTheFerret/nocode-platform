import { AsyncLocalStorage } from "node:async_hooks";

import { decode, encode, encodedSize, type Json } from "./codec";
import type {
  Duration,
  StepInfo,
  StepOptions,
  WaitOptions,
  WorkflowContext,
  WorkflowDb,
} from "./context";
import { toMilliseconds } from "./duration";
import type { ExecutionOutcome, EngineLogger } from "./engine";
import { type FaultPoint, type Faults, SimulatedCrash } from "./faults";
import type { Registry } from "./registry";
import { LeaseLost, type RunRow, type StepRow, type Store, UnknownEvent } from "./store";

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

function isHalt(error: unknown) {
  return (
    error instanceof Suspend ||
    error instanceof LeaseLost ||
    error instanceof Interrupted ||
    error instanceof SimulatedCrash
  );
}

function serializeError(error: unknown): Json {
  return error instanceof Error
    ? { name: error.name, message: error.message, stack: error.stack ?? null }
    : { name: "Error", message: String(error) };
}

export interface RunnerDeps {
  store: Store;
  registry: Registry;
  faults: Faults | undefined;
  logger: EngineLogger;
  workerId: string;
  heartbeatMs: number;
  maxOutputBytes: number;
}

/** What one execution of a run shares between its contexts. */
interface Execution {
  deps: RunnerDeps;
  run: RunRow;
  steps: Map<string, StepRow>;
  /** Once set, the replay is over: whatever the workflow caught, nothing more gets written. */
  halt?: Error;
  leaseLost?: boolean;
}

/** What is known while the function of a step runs. */
interface StepScope {
  key: string;
  /** The transaction of its checkpoint, for a transactional step. */
  tx?: WorkflowDb;
  emissions: Map<string, number>;
}

const stepScope = new AsyncLocalStorage<StepScope>();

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
  private readonly prefix: string;
  /** How many times each event was emitted from this context: what numbers the emissions. */
  private readonly emissions = new Map<string, number>();
  private readonly scopes = new Map<string, DurableContext>();

  constructor(execution: Execution, prefix: string) {
    this.execution = execution;
    this.prefix = prefix;
  }

  get db(): WorkflowDb {
    return stepScope.getStore()?.tx ?? this.execution.deps.store.db;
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
    const { execution } = this;
    if (!execution.halt && execution.leaseLost) {
      execution.halt = new LeaseLost();
    }
    if (execution.halt) {
      throw execution.halt;
    }
  }

  /** `step`, `sleep` and `waitFor` belong to the workflow, not to the function of a step. */
  private assertOutsideStep(method: string) {
    if (stepScope.getStore()) {
      throw new Error(`ctx.${method} cannot be called inside a step`);
    }
  }

  private async fault(point: FaultPoint, stepKey: string) {
    const { faults, workerId } = this.execution.deps;
    await faults?.at({ point, workerId, runId: this.execution.run.id, stepKey });
  }

  private call<T>(work: () => Promise<T>) {
    return engineCall(this.execution, work);
  }

  /** A write of the run: in a transaction that first checks the lease. */
  private guarded<T>(work: (tx: WorkflowDb) => Promise<T>) {
    const { store } = this.execution.deps;
    return store.transaction(async (tx) => {
      await store.guard(tx, this.execution.run.id);
      return work(tx);
    });
  }

  private suspended(): never {
    this.execution.halt = new Suspend();
    throw this.execution.halt;
  }

  async step<T>(
    id: string,
    fn: (info: StepInfo) => Promise<T>,
    options: StepOptions = {},
  ): Promise<T> {
    this.assertRunning();
    this.assertOutsideStep("step");
    const key = this.key(id);
    const known = this.execution.steps.get(key);
    if (known?.status === "completed") {
      return decode(known.output) as T;
    }
    if (known?.status === "failed") {
      throw new StepFailedError(known.error);
    }
    const attemptsSoFar = known?.attempts ?? 0;
    const info = {
      idempotencyKey: `${this.execution.run.id}:${key}`,
      attempt: attemptsSoFar + 1,
    };
    const attempt = options.transactional
      ? this.attemptInTransaction(key, attemptsSoFar, info, fn)
      : this.attempt(key, attemptsSoFar, info, fn);
    const result = await attempt;
    if (result.failed) {
      return this.handleFailure(key, attemptsSoFar + 1, options, result.error);
    }
    return decode(result.encoded) as T;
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

  /** At least once: the function runs outside of any transaction, then its result is recorded. */
  private async attempt<T>(
    key: string,
    attemptsSoFar: number,
    info: StepInfo,
    fn: (info: StepInfo) => Promise<T>,
  ): Promise<AttemptResult> {
    const { store } = this.execution.deps;
    const runId = this.execution.run.id;
    await this.call(() =>
      this.guarded((tx) => store.writeStep(tx, runId, key, { status: "running" })),
    );

    let encoded: Json;
    try {
      const value = await stepScope.run({ key, emissions: new Map() }, () => fn(info));
      this.assertRunning();
      encoded = this.checkedOutput(value);
    } catch (error) {
      if (isHalt(error)) {
        throw error;
      }
      return { failed: true, error };
    }

    await this.call(async () => {
      await this.fault("before-checkpoint", key);
      const row = await this.guarded(async (tx) => {
        const written = await store.writeStep(tx, runId, key, {
          status: "completed",
          attempts: attemptsSoFar + 1,
          output: encoded,
          error: null,
          finishedAt: store.now,
        });
        await this.fault("before-commit", key);
        return written;
      });
      this.execution.steps.set(key, row);
      await this.fault("after-checkpoint", key);
    });
    return { failed: false, encoded };
  }

  /** Exactly once: the function, its writes, its emissions and the checkpoint commit together. */
  private async attemptInTransaction<T>(
    key: string,
    attemptsSoFar: number,
    info: StepInfo,
    fn: (info: StepInfo) => Promise<T>,
  ): Promise<AttemptResult> {
    const { store } = this.execution.deps;
    const runId = this.execution.run.id;
    // What the function threw, told apart from a failure of the checkpoint or of the commit.
    const attempt: { failure?: { error: unknown } } = {};
    let encoded: Json = null;
    try {
      const row = await store.transaction(async (tx) => {
        try {
          const value = await stepScope.run({ key, tx, emissions: new Map() }, () => fn(info));
          this.assertRunning();
          encoded = this.checkedOutput(value);
        } catch (error) {
          if (!isHalt(error)) {
            attempt.failure = { error };
          }
          throw error;
        }
        await this.fault("before-checkpoint", key);
        await store.guard(tx, runId);
        const written = await store.writeStep(tx, runId, key, {
          status: "completed",
          attempts: attemptsSoFar + 1,
          output: encoded,
          error: null,
          finishedAt: store.now,
        });
        await this.fault("before-commit", key);
        return written;
      });
      this.execution.steps.set(key, row);
    } catch (error) {
      if (attempt.failure) {
        return { failed: true, error: attempt.failure.error };
      }
      throw haltOn(this.execution, error);
    }
    await this.call(() => this.fault("after-checkpoint", key));
    return { failed: false, encoded };
  }

  private async handleFailure(
    key: string,
    attempts: number,
    options: StepOptions,
    thrown: unknown,
  ): Promise<never> {
    const { store } = this.execution.deps;
    const runId = this.execution.run.id;
    const error = serializeError(thrown);

    if (attempts < (options.attempts ?? 1)) {
      const delayMs = toMilliseconds(options.backoff ?? "1s") * 2 ** (attempts - 1);
      await this.call(() =>
        this.guarded(async (tx) => {
          await store.writeStep(tx, runId, key, {
            status: "pending",
            attempts,
            error,
            wakeAt: store.delay(delayMs),
          });
          await store.suspend(tx, runId, "sleeping", key);
        }),
      );
      return this.suspended();
    }

    const row = await this.call(() =>
      this.guarded((tx) =>
        store.writeStep(tx, runId, key, {
          status: "failed",
          attempts,
          error,
          finishedAt: store.now,
        }),
      ),
    );
    this.execution.steps.set(key, row);
    throw new StepFailedError(error);
  }

  async sleep(id: string, duration: Duration): Promise<void> {
    this.assertRunning();
    this.assertOutsideStep("sleep");
    const key = this.key(id);
    const known = this.execution.steps.get(key);
    if (known?.status === "completed") {
      return;
    }
    const { store } = this.execution.deps;
    const runId = this.execution.run.id;
    if (known) {
      const finished = await this.call(() =>
        this.guarded((tx) => store.finishSleepIfDue(tx, runId, key)),
      );
      if (finished) {
        this.execution.steps.set(key, finished);
        return;
      }
    }
    const delayMs = toMilliseconds(duration);
    await this.call(async () => {
      await this.fault("before-suspend", key);
      await this.guarded(async (tx) => {
        if (!known) {
          await store.writeStep(tx, runId, key, {
            kind: "sleep",
            status: "pending",
            wakeAt: store.delay(delayMs),
          });
        }
        await store.suspend(tx, runId, "sleeping", key);
      });
    });
    this.suspended();
  }

  async waitFor<T>(id: string, event: string, options: WaitOptions): Promise<T | null> {
    this.assertRunning();
    this.assertOutsideStep("waitFor");
    const key = this.key(id);
    const known = this.execution.steps.get(key);
    if (known?.status === "completed") {
      return decode(known.output) as T | null;
    }
    const { store } = this.execution.deps;
    const runId = this.execution.run.id;

    if (!known) {
      const timeoutMs = toMilliseconds(options.timeout);
      const eventId = await this.eventIdOf(event);
      // Committed before looking for an emission: one that comes after the look finds the wait.
      await this.call(async () => {
        await this.guarded((tx) =>
          store.registerWait(tx, runId, key, { eventId, match: options.match, timeoutMs }),
        );
        await this.fault("wait-registering", key);
      });
    }

    const settled = await this.call(() => this.guarded((tx) => store.settleWait(tx, runId, key)));
    if (settled && settled.status === "completed") {
      this.execution.steps.set(key, settled);
      return decode(settled.output) as T | null;
    }

    const released = await this.call(async () => {
      await this.fault("before-suspend", key);
      return this.guarded((tx) => store.suspendOnWait(tx, runId, key));
    });
    if (released) {
      this.execution.steps.set(key, released);
      return decode(released.output) as T | null;
    }
    return this.suspended();
  }

  /** An event that does not exist is the fault of the workflow; a failed query is not. */
  private async eventIdOf(event: string) {
    const { store } = this.execution.deps;
    try {
      return await store.eventId(store.db, event);
    } catch (error) {
      if (error instanceof UnknownEvent) {
        throw error;
      }
      throw haltOn(this.execution, error);
    }
  }

  async emit(event: string, payload: unknown): Promise<void> {
    this.assertRunning();
    const { store, registry } = this.execution.deps;
    const encoded = encode(registry.parsePayload(event, payload));
    const runId = this.execution.run.id;
    const step = stepScope.getStore();

    if (step?.tx) {
      // It commits, or rolls back, with its step: nothing to remember.
      const { tx } = step;
      await store.insertOccurrence(tx, event, encoded, { runId, stepKey: step.key });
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
    const row = await this.call(() =>
      this.guarded(async (tx) => {
        await store.insertOccurrence(tx, event, encoded, { runId, stepKey: key });
        return store.writeStep(tx, runId, key, {
          status: "completed",
          attempts: 1,
          finishedAt: store.now,
        });
      }),
    );
    this.execution.steps.set(key, row);
  }
}

type AttemptResult = { failed: false; encoded: Json } | { failed: true; error: unknown };

function outcomeOf(halt: unknown, deps: RunnerDeps, runId: string): ExecutionOutcome {
  if (halt instanceof Suspend) {
    return "suspended";
  }
  if (halt instanceof LeaseLost) {
    return "lease-lost";
  }
  if (halt instanceof Interrupted) {
    deps.logger.warn({ err: halt.cause, runId }, "The execution of a run was interrupted");
  }
  return "crashed";
}

async function settle(
  execution: Execution,
  write: () => Promise<boolean>,
  outcome: ExecutionOutcome,
): Promise<ExecutionOutcome> {
  try {
    return (await engineCall(execution, write)) ? outcome : "lease-lost";
  } catch (error) {
    return outcomeOf(error, execution.deps, execution.run.id);
  }
}

/** Claims a run and replays it as far as it can go. Never throws for what the workflow does. */
export async function executeRun(deps: RunnerDeps, runId: string): Promise<ExecutionOutcome> {
  const { store, registry, logger, faults, workerId, heartbeatMs } = deps;

  const owner = await store.workflowOf(runId);
  if (!owner) {
    return "not-claimed";
  }
  const workflow = registry.workflow(owner.slug, owner.version);
  if (!workflow) {
    logger.warn({ runId, ...owner }, "No code for this version of the workflow here");
    return "not-claimed";
  }
  const run = await store.claim(runId);
  if (!run) {
    return "not-claimed";
  }

  const execution: Execution = { deps, run, steps: new Map() };
  const heartbeat = setInterval(() => {
    store.renewLease(runId).then(
      (held) => {
        if (!held) {
          execution.leaseLost = true;
        }
      },
      (error: unknown) => logger.warn({ err: error, runId }, "A lease could not be renewed"),
    );
  }, heartbeatMs);

  try {
    await engineCall(execution, async () => {
      await faults?.at({ point: "after-claim", workerId, runId });
      for (const step of await store.loadSteps(runId)) {
        execution.steps.set(step.stepKey, step);
      }
    });
    const input = workflow.input.parse(decode(run.input));
    const output = encode(await workflow.run(new DurableContext(execution, ""), input as never));
    if (execution.halt) {
      throw execution.halt;
    }
    return await settle(execution, () => store.completeRun(runId, output), "completed");
  } catch (error) {
    const halt = execution.halt ?? (isHalt(error) ? error : undefined);
    if (halt) {
      return outcomeOf(halt, deps, runId);
    }
    return settle(execution, () => store.failRun(runId, serializeError(error)), "failed");
  } finally {
    clearInterval(heartbeat);
  }
}
