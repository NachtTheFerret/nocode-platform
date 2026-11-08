import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Redis } from "ioredis";
import type { Pool } from "pg";

import type { Faults } from "./faults";
import type { EventDefinition, WorkflowDefinition } from "./registry";

export interface EngineOptions {
  /** The engine takes its connection for LISTEN from its pool. */
  db: NodePgDatabase & { $client: Pool };
  connection: Redis;
  workflows: readonly WorkflowDefinition[];
  events?: readonly EventDefinition[];
  /** Who holds the leases. A new identifier by default. */
  workerId?: string;
  /** How many runs the worker executes at once. */
  concurrency?: number;
  leaseMs?: number;
  heartbeatMs?: number;
  /** How often the catch-up task looks for due runs and expired leases. */
  catchUpIntervalMs?: number;
  /** How often the dispatcher looks for emissions, without being notified. */
  sweepIntervalMs?: number;
  /** The largest output of a step, encoded, in bytes. */
  maxOutputBytes?: number;
  /** Interruptions injected by the tests. */
  faults?: Faults;
}

/** What may run in this process. All of it by default. */
export interface EngineRoles {
  worker?: boolean;
  dispatcher?: boolean;
  catchUp?: boolean;
}

export type ExecutionOutcome =
  /** Held by another worker, not due yet, or finished: nothing was done. */
  | "not-claimed"
  | "completed"
  | "failed"
  /** Asleep or waiting, with the lease given back. */
  | "suspended"
  /** The lease was lost during the execution: its writes were rejected. */
  | "lease-lost"
  /** A simulated crash stopped it: the lease stays until it expires. */
  | "crashed";

export interface Engine {
  readonly workerId: string;
  /** Records the workflows and the events of the code. Safe to run from several processes. */
  sync(): Promise<void>;
  start(roles?: EngineRoles): Promise<void>;
  stop(): Promise<void>;
  /** Creates a run and wakes it. Returns its id. */
  trigger(slug: string, input: unknown, options?: { idempotencyKey?: string }): Promise<string>;
  /** Records an emission and notifies the dispatcher. Returns the id of the occurrence. */
  emit(event: string, payload: unknown): Promise<string>;
  /** Claims a run and executes it as far as it can go: what a wake-up does. */
  execute(runId: string): Promise<ExecutionOutcome>;
  /** Distributes the emissions not yet dispatched, and returns how many. */
  dispatchOnce(): Promise<number>;
  /** Wakes the due runs and those whose lease has expired, and returns how many. */
  catchUpOnce(): Promise<number>;
}

export function createEngine(_options: EngineOptions): Engine {
  throw new Error("not implemented");
}
