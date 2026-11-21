import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";

/** A number of milliseconds, or a string such as `300ms`, `5s`, `2h`. */
export type Duration = number | `${number}${"ms" | "s" | "m" | "h" | "d"}`;

/** The database as a step sees it: the transaction of its checkpoint, in a transactional step. */
export type WorkflowDb = PgAsyncDatabase<NodePgQueryResultHKT>;

/** Given to the function of a step. */
export interface StepInfo {
  /** The same for every execution of the step: to pass on to external calls. */
  idempotencyKey: string;
  /** 1 for the first attempt. */
  attempt: number;
}

/** What a step does once its attempts are spent. */
export type OnFailure<T> = { action: "fail" } | { action: "skip"; value: T };

export interface StepOptions<T = unknown> {
  /** How many times the step may run, the first included. 1 by default. */
  attempts?: number;
  /** The delay before the second attempt; it doubles with each of the next. */
  backoff?: Duration;
  /** Runs the step in the transaction of its checkpoint, with the emissions it produces. */
  transactional?: boolean;
  /** `fail` by default: the error goes up into the workflow. */
  onFailure?: OnFailure<T>;
  /**
   * Undoes the step once it has succeeded, if something fails later. It may run more than once,
   * so its effects must be idempotent; its steps have their keys under `undo:<key of this step>`.
   * Its steps are never undone: an `undo` given to one of them does not run.
   */
  undo?: (ctx: WorkflowContext, output: T) => Promise<unknown>;
  /**
   * What the step works on, for the journal: the engine only shows it. A function, so that a replay
   * computes nothing. Nor does a run in a request, which records nothing.
   */
  input?: () => unknown;
}

export interface TryBlock<T> {
  steps: (ctx: WorkflowContext) => Promise<T>;
  /** Given what `steps` threw. Without it, the failure goes on, after `finally`. */
  catch?: (ctx: WorkflowContext, error: unknown) => Promise<T>;
  /** After `steps` and `catch`, whether they failed or not. Never for a pause or a crash. */
  finally?: (ctx: WorkflowContext) => Promise<unknown>;
}

export interface RollbackOptions {
  /** `block` by default: the steps of the block of this `catch`. */
  scope?: "block" | "run";
}

export interface WaitOptions {
  /** What the payload must contain: `payload @> match`. Every value of it must be defined. */
  match?: Record<string, unknown>;
  timeout: Duration;
}

export interface WorkflowContext {
  readonly db: WorkflowDb;
  step<T>(id: string, fn: (info: StepInfo) => Promise<T>, opts?: StepOptions<T>): Promise<T>;
  sleep(id: string, duration: Duration): Promise<void>;
  /** The payload of the emission that released the wait, or `null` once the timeout has passed. */
  waitFor<T>(id: string, event: string, opts: WaitOptions): Promise<T | null>;
  emit(event: string, payload: unknown): Promise<void>;
  /** A context whose keys are under `path`: one per iteration of a loop, one per branch. */
  scope(path: string): WorkflowContext;
  /** A `try`/`catch`/`finally` that knows a failure from a pause. Its keys are under `id`. */
  try<T>(id: string, block: TryBlock<T>): Promise<T>;
  /** In a `catch`: undoes the steps done so far, the latest first. */
  rollback(options?: RollbackOptions): Promise<void>;
}
