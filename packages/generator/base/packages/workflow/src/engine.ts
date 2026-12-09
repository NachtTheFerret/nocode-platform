import { randomUUID } from "node:crypto";

import type { AnyRelations } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Redis } from "ioredis";
import type { Pool } from "pg";

import { BackgroundLoop } from "./background-loop";
import { encode } from "./codec";
import { Dispatcher } from "./dispatcher";
import type { Faults } from "./faults";
import { createRegistry, type EventDefinition, type WorkflowDefinition } from "./registry";
import { executeRun, type RunnerDeps } from "./runner";
import { Store } from "./store";
import { runSync } from "./sync-context";
import type { TestTools } from "./test-tools";
import { createWakeQueue, wakeJobOf, type WakeUp } from "./wake";

/** Nest's Logger and pino have this shape. */
export interface EngineLogger {
  warn(context: object, message: string): void;
}

export interface EngineOptions {
  /** The engine takes its connection for LISTEN from its pool. */
  db: NodePgDatabase<AnyRelations> & { $client: Pool };
  connection: Redis;
  /**
   * The app the engine runs in, when several share the database: its runs wake through a queue
   * of its own. Whatever the app, the engine takes only the runs of its workflows.
   */
  app?: string;
  workflows: readonly WorkflowDefinition[];
  events?: readonly EventDefinition[];
  /** Who holds the leases. A new identifier by default. */
  workerId?: string;
  /** How many runs the worker executes at once. 5 by default. */
  concurrency?: number;
  /** 30 s by default. */
  leaseMs?: number;
  /** A third of the lease by default. */
  heartbeatMs?: number;
  /** How often the catch-up task looks for due runs and expired leases. 1 s by default. */
  catchUpIntervalMs?: number;
  /** How often the dispatcher looks for emissions, without being notified. 5 s by default. */
  sweepIntervalMs?: number;
  /** The largest output of a step, encoded, in bytes. 256 KiB by default. */
  maxOutputBytes?: number;
  logger?: EngineLogger;
  /** Interruptions injected by the tests. */
  faults?: Faults;
  /** The tools of the test mode: where it is open, in development by default. */
  testTools?: TestTools;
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
  /** A crash, simulated, or the database gone: the lease stays until it expires. */
  | "crashed";

/** What the test mode does to a run, in development: on a run of a workflow of this engine. */
export interface EngineTestMode {
  readonly tools: TestTools;
  /**
   * Lets a run stopped at a breakpoint go on; `step`: until its next step only. False for a run
   * that is not paused.
   */
  resume(runId: string, options?: { step?: boolean }): Promise<boolean>;
  /** Ends now the sleep, the wait or the delay before a retry of a run. False if it has none. */
  advance(runId: string): Promise<boolean>;
}

export interface Engine {
  readonly workerId: string;
  /** Whether a run is of a workflow, at a version, that this engine has the code for. */
  owns(runId: string): Promise<boolean>;
  /** The tools of the test mode, when the engine was made with them. */
  readonly test?: EngineTestMode;
  /** Records the workflows and the events of the code. Safe to run from several processes. */
  sync(): Promise<void>;
  start(roles?: EngineRoles): Promise<void>;
  stop(): Promise<void>;
  /** Creates a run and wakes it. Returns its id. */
  trigger(slug: string, input: unknown, options?: { idempotencyKey?: string }): Promise<string>;
  /** Records an emission and notifies the dispatcher. Returns the id of the occurrence. */
  emit(event: string, payload: unknown): Promise<string>;
  /**
   * Claims a run and executes it as far as it can go: what a wake-up does, the clock of Postgres
   * alone telling whether the run is due.
   */
  execute(runId: string): Promise<ExecutionOutcome>;
  /** Runs a workflow in the request: not recorded, and not resumed if the process dies. */
  runSync<Output>(workflow: WorkflowDefinition<Output>, input: unknown): Promise<Output>;
  /** Distributes the emissions not yet dispatched, and returns how many. */
  dispatchOnce(): Promise<number>;
  /** Wakes the due runs and those whose lease has expired, and returns how many. */
  catchUpOnce(): Promise<number>;
}

/**
 * What one pass of the catch-up task sends: at most this many due runs, and this many expired
 * leases. Also how many wake-ups may wait in the queue before it sends more: with the workers
 * down, the queue must not grow by a job per run per pass.
 */
const CATCH_UP_BATCH = 500;

const consoleLogger: EngineLogger = {
  warn: (context, message) => console.warn(message, context),
};

/** During an outage, BullMQ reports each attempt to reconnect: what is reported once is enough. */
function createOutageReporter(connection: Redis, logger: EngineLogger) {
  let reported = false;
  const onReady = () => {
    reported = false;
  };
  connection.on("ready", onReady);
  return {
    failure: (message: string) => (error: Error) => {
      const down = connection.status !== "ready";
      if (!down || !reported) {
        logger.warn({ err: error }, message);
      }
      reported = down;
    },
    dispose: () => connection.off("ready", onReady),
  };
}

export function createEngine(options: EngineOptions): Engine {
  const { db, connection, workflows, events = [], faults, logger = consoleLogger } = options;
  const workerId = options.workerId ?? `worker-${randomUUID()}`;
  const leaseMs = options.leaseMs ?? 30_000;

  // Its kept versions are workflows of their own, with the same slug.
  const store = new Store(db, workerId, leaseMs, workflows);
  const registry = createRegistry(workflows, events);
  const wakeJob = wakeJobOf(options.app);
  const wakeQueue = createWakeQueue(connection, wakeJob);
  const outages = createOutageReporter(connection, logger);
  wakeQueue.queue.on("error", outages.failure("The wake-up queue failed"));

  /**
   * A wake-up that is not sent is not lost: the run is due in Postgres. Sent together, as the
   * timeouts then expire together: a Valkey that stops answering costs one, not one per run.
   */
  async function wake(wakeUps: WakeUp[]) {
    const results = await Promise.allSettled(wakeUps.map((wakeUp) => wakeQueue.wake(wakeUp)));
    const failures = results.filter((result) => result.status === "rejected");
    const [firstFailure] = failures;
    if (firstFailure) {
      logger.warn(
        { err: firstFailure.reason, failures: failures.length },
        "Wake-ups could not be sent: catch-up will send them",
      );
    }
    return results.length - failures.length;
  }

  const runnerDeps: RunnerDeps = {
    store,
    registry,
    faults,
    logger,
    heartbeatMs: options.heartbeatMs ?? Math.floor(leaseMs / 3),
    maxOutputBytes: options.maxOutputBytes ?? 256 * 1024,
    testTools: options.testTools,
  };

  const dispatcher = new Dispatcher({
    store,
    pool: db.$client,
    faults,
    logger,
    sweepIntervalMs: options.sweepIntervalMs ?? 5000,
    wake,
  });

  async function catchUpOnce() {
    if ((await wakeQueue.backlog()) >= CATCH_UP_BATCH) {
      return 0;
    }
    return wake(await store.dueRuns(CATCH_UP_BATCH));
  }

  const catchUp = new BackgroundLoop(
    options.catchUpIntervalMs ?? 1000,
    catchUpOnce,
    (error) => logger.warn({ err: error }, "The catch-up task is failing, and keeps trying"),
    () => logger.warn({}, "The catch-up task has recovered"),
  );

  let worker: ReturnType<typeof wakeJob.createWorker> | undefined;

  async function owns(runId: string) {
    const identity = await store.workflowOf(runId);
    return (
      identity !== undefined && registry.workflow(identity.slug, identity.version) !== undefined
    );
  }

  const tools = options.testTools;
  const test: EngineTestMode | undefined = tools && {
    tools,
    async resume(runId, { step = false } = {}) {
      const key = await store.pausedAt(runId);
      if (key === undefined) {
        return false;
      }
      // Before the run is due: its replay may start at once, and must pass this step.
      tools.letGo(runId, key, { step });
      const wakeUp = await store.unpause(runId);
      if (!wakeUp) {
        tools.forget(runId, key);
        return false;
      }
      await wake([wakeUp]);
      return true;
    },
    async advance(runId) {
      const wakeUp = await store.advance(runId);
      if (!wakeUp) {
        return false;
      }
      await wake([wakeUp]);
      return true;
    },
  };

  return {
    workerId,
    owns,
    ...(test && { test }),

    sync: () => store.sync(workflows, events),

    async start(roles = {}) {
      if (roles.worker ?? true) {
        worker = wakeJob.createWorker(
          connection,
          async ({ runId, dueAt }) => {
            await executeRun(runnerDeps, runId, dueAt);
          },
          { concurrency: options.concurrency ?? 5 },
        );
        // Without a listener, an error of the worker would end the process.
        worker.on("error", outages.failure("The wake-up worker failed"));
        worker.on("failed", (job, error) => {
          logger.warn({ err: error, runId: job?.data.runId }, "A wake-up failed");
        });
      }
      if (roles.dispatcher ?? true) {
        await dispatcher.start();
      }
      if (roles.catchUp ?? true) {
        catchUp.start();
      }
    },

    async stop() {
      await Promise.all([catchUp.stop(), dispatcher.stop()]);
      // Without Valkey, the loop of the worker is waiting for it, and would never end.
      await worker?.close(connection.status !== "ready");
      await wakeQueue.queue.close();
      outages.dispose();
    },

    async trigger(slug, input, triggerOptions = {}) {
      registry.latest(slug).input.parse(input);
      const wakeUp = await store.createRun(slug, encode(input), triggerOptions.idempotencyKey);
      await faults?.at({ point: "before-enqueue", runId: wakeUp.runId });
      await wake([wakeUp]);
      return wakeUp.runId;
    },

    // Async: a payload the schema refuses must reject, not throw at the call.
    async emit(event, payload) {
      return store.insertOccurrence(store.db, event, registry.encodePayload(event, payload));
    },

    execute: (runId) => executeRun(runnerDeps, runId),
    runSync: (workflow, input) => runSync({ store, registry, logger }, workflow, input),
    dispatchOnce: () => dispatcher.dispatchOnce(),
    catchUpOnce,
  };
}
