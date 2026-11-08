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

export interface StepOptions {
  /** How many times the step may run, the first included. 1 by default. */
  attempts?: number;
  /** The delay before the second attempt; it doubles with each of the next. */
  backoff?: Duration;
  /** Runs the step in the transaction of its checkpoint, with the emissions it produces. */
  transactional?: boolean;
}

export interface WaitOptions {
  /** What the payload must contain: `payload @> match`. */
  match?: Record<string, unknown>;
  timeout: Duration;
}

export interface WorkflowContext {
  readonly db: WorkflowDb;
  step<T>(id: string, fn: (info: StepInfo) => Promise<T>, opts?: StepOptions): Promise<T>;
  sleep(id: string, duration: Duration): Promise<void>;
  /** The payload of the emission that released the wait, or `null` once the timeout has passed. */
  waitFor<T>(id: string, event: string, opts: WaitOptions): Promise<T | null>;
  emit(event: string, payload: unknown): Promise<void>;
  /** A context whose keys are under `path`: one per iteration of a loop, one per branch. */
  scope(path: string): WorkflowContext;
}
