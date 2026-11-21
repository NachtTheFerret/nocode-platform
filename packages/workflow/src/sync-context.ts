import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { sql } from "drizzle-orm";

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
import { toMilliseconds } from "./duration";
import type { EngineLogger } from "./engine";
import { swallowedStatement } from "./errors";
import type { Registry, WorkflowDefinition } from "./registry";
import type { Block, PendingUndo } from "./runner";
import type { Store } from "./store";

export interface SyncDeps {
  store: Store;
  registry: Registry;
  logger: EngineLogger;
}

/** What one call of a workflow shares between its contexts. */
interface Call {
  deps: SyncDeps;
  id: string;
  seen: Set<string>;
  undos: PendingUndo[];
  blocks: Block[];
  /** The emissions already made by a step, which its next attempt must not make again. */
  emitted: Set<string>;
}

interface RunningStep {
  key: string;
  /** The transaction of a transactional step. */
  tx?: WorkflowDb;
  /** What numbers its emissions, in this attempt. A transactional step has none: they roll back. */
  emissions?: Map<string, number>;
}

const runningStep = new AsyncLocalStorage<RunningStep>();

/**
 * The same workflow code, run in the request: nothing is recorded, and nothing resumes it if the
 * process dies. There is no replay here, so a JavaScript `finally` is the right one.
 */
class SynchronousContext implements WorkflowContext {
  private readonly call: Call;
  private readonly store: Store;
  private readonly prefix: string;
  private readonly scopes = new Map<string, SynchronousContext>();

  constructor(call: Call, prefix: string) {
    this.call = call;
    this.store = call.deps.store;
    this.prefix = prefix;
  }

  get db(): WorkflowDb {
    return runningStep.getStore()?.tx ?? this.store.db;
  }

  scope(path: string): WorkflowContext {
    let scoped = this.scopes.get(path);
    if (!scoped) {
      scoped = new SynchronousContext(this.call, this.key(path));
      this.scopes.set(path, scoped);
    }
    return scoped;
  }

  private key(id: string) {
    return this.prefix ? `${this.prefix}.${id}` : id;
  }

  private assertOutsideStep(method: string) {
    if (runningStep.getStore()) {
      throw new Error(`ctx.${method} cannot be called inside a step`);
    }
  }

  private enter(method: string, id: string) {
    this.assertOutsideStep(method);
    const key = this.key(id);
    if (this.call.seen.has(key)) {
      throw new Error(`The id ${key} is used twice in this run: use ctx.scope in a loop`);
    }
    this.call.seen.add(key);
    return key;
  }

  private attempt<T>(
    key: string,
    fn: (info: StepInfo) => Promise<T>,
    info: StepInfo,
    transactional: boolean | undefined,
  ): Promise<T> {
    if (!transactional) {
      return runningStep.run({ key, emissions: new Map() }, () => fn(info));
    }
    return this.store.transaction(async (tx) => {
      const output = await runningStep.run({ key, tx }, () => fn(info));
      try {
        // Postgres answers the commit of an aborted transaction with a rollback, and no error.
        await tx.execute(sql`select 1`);
      } catch (error) {
        throw swallowedStatement(error) ?? error;
      }
      return output;
    });
  }

  async step<T>(
    id: string,
    fn: (info: StepInfo) => Promise<T>,
    options: StepOptions<T> = {},
  ): Promise<T> {
    const key = this.enter("step", id);
    const idempotencyKey = `${this.call.id}:${key}`;
    const { attempts = 1, backoff = "1s", onFailure, transactional, undo } = options;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const output = await this.attempt(key, fn, { idempotencyKey, attempt }, transactional);
        if (undo) {
          this.call.undos.push({ key, run: (ctx) => undo(ctx, output) });
        }
        return output;
      } catch (error) {
        if (attempt < attempts) {
          await delay(toMilliseconds(backoff) * 2 ** (attempt - 1));
        } else if (onFailure?.action === "skip") {
          return onFailure.value;
        } else {
          throw error;
        }
      }
    }
  }

  private refuse(method: string): Promise<never> {
    return Promise.reject(
      new Error(`ctx.${method} needs a durable workflow: a request cannot wait`),
    );
  }

  sleep(_id: string, _duration: Duration): Promise<void> {
    return this.refuse("sleep");
  }

  waitFor<T>(_id: string, _event: string, _options: WaitOptions): Promise<T | null> {
    return this.refuse("waitFor");
  }

  async emit(event: string, payload: unknown): Promise<void> {
    const encoded = this.call.deps.registry.encodePayload(event, payload);
    const step = runningStep.getStore();
    if (!step?.emissions) {
      await this.store.insertOccurrence(this.db, event, encoded);
      return;
    }
    const rank = step.emissions.get(event) ?? 0;
    step.emissions.set(event, rank + 1);
    const key = `${step.key}.emit:${event}#${rank}`;
    if (!this.call.emitted.has(key)) {
      await this.store.insertOccurrence(this.db, event, encoded);
      this.call.emitted.add(key);
    }
  }

  async try<T>(id: string, block: TryBlock<T>): Promise<T> {
    this.enter("try", id);
    const { blocks, undos } = this.call;
    const current: Block = { undosFrom: undos.length, catching: false };
    blocks.push(current);
    try {
      try {
        return await block.steps(this.scope(`${id}.try`));
      } catch (error) {
        if (!block.catch) {
          throw error;
        }
        current.catching = true;
        return await block.catch(this.scope(`${id}.catch`), error);
      }
    } finally {
      blocks.pop();
      await block.finally?.(this.scope(`${id}.finally`));
    }
  }

  async rollback({ scope = "block" }: RollbackOptions = {}): Promise<void> {
    this.assertOutsideStep("rollback");
    const block = this.call.blocks.at(-1);
    if (!block?.catching) {
      throw new Error("ctx.rollback belongs in the catch of a ctx.try");
    }
    await this.undoFrom(scope === "run" ? 0 : block.undosFrom);
  }

  /** The latest first. An undo that fails is reported, and stops nothing. */
  async undoFrom(index: number) {
    const { undos, deps } = this.call;
    // Taken off first, as the steps of an undo put their own undos on the list: never run, these
    // are dropped after.
    const pending = undos.splice(index);
    for (const { key, run } of pending.toReversed()) {
      try {
        await run(new SynchronousContext(this.call, `undo:${key}`));
      } catch (error) {
        deps.logger.warn({ err: error, stepKey: key }, "A step could not be undone");
      }
    }
    undos.splice(index);
  }
}

/** Runs a workflow in the request, and gives what it returns or throws what it throws. */
export async function runSync<Output>(
  deps: SyncDeps,
  workflow: WorkflowDefinition<Output>,
  input: unknown,
): Promise<Output> {
  const parsed = workflow.input.parse(input);
  const call: Call = {
    deps,
    id: randomUUID(),
    seen: new Set(),
    undos: [],
    blocks: [],
    emitted: new Set(),
  };
  const context = new SynchronousContext(call, "");
  try {
    return await workflow.run(context, parsed as never);
  } catch (error) {
    if (workflow.rollbackOnFailure) {
      await context.undoFrom(0);
    }
    throw error;
  }
}
