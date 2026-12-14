import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { closeConnection, createConnection } from "@repo/queue";
import { asc, eq, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Redis } from "ioredis";
import { afterAll, afterEach, beforeEach } from "vitest";

import { createEngine, type Engine, type EngineOptions, type EngineRoles } from "../engine";
import type { RunRow, StepRow } from "../store";
import { wfEventOccurrences, wfEvents, wfRuns, wfSteps } from "../tables";
import type { ChildWorkerConfig, ChildWorkerMessage } from "./child-worker";
import { effects, TIMINGS } from "./fixtures";

type RunStatus = RunRow["status"];

const FINAL_STATUSES: readonly RunStatus[] = ["completed", "failed", "cancelled"];

/** Long enough for a worker in a child process to start, on a busy machine. */
const WAIT_TIMEOUT_MS = 20_000;

/** Polls until `probe` gives something. Never a fixed delay: the machine may be busy. */
export async function waitUntil<T>(
  label: string,
  probe: () => Promise<T | undefined | null | false>,
): Promise<T> {
  // Not Date: a test may give the process a wrong clock.
  const deadline = performance.now() + WAIT_TIMEOUT_MS;
  for (;;) {
    const value = await probe();
    if (value) {
      return value;
    }
    if (performance.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await delay(20);
  }
}

/** Where a test stops a step, knowing when it got there. */
export interface Gate {
  /** For the step: opens `reached`, then waits for `release`. */
  hold(): Promise<void>;
  readonly reached: Promise<void>;
  release(): void;
}

function createGate(): Gate {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  return {
    hold() {
      reached.resolve();
      return released.promise;
    },
    reached: reached.promise,
    release: released.resolve,
  };
}

function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set: run pnpm bootstrap`);
  }
  return value;
}

/** The tests empty what they use: never a database, or a Valkey, that holds anything else. */
function testUrls() {
  const databaseUrl = requiredEnv("DATABASE_URL");
  if (!new URL(databaseUrl).pathname.endsWith("_test")) {
    throw new Error("The tests of the engine must run on the database of the tests");
  }
  const valkeyUrl = requiredEnv("VALKEY_URL");
  if (["", "/", "/0"].includes(new URL(valkeyUrl).pathname)) {
    throw new Error(
      "The tests of the engine flush Valkey: give them a logical database of their own",
    );
  }
  return { databaseUrl, valkeyUrl };
}

class ChildWorker {
  private readonly child: ChildProcess;
  private readonly closed: Promise<unknown>;
  private readonly messages = new Set<ChildWorkerMessage["type"]>();
  private isClosed = false;
  private stderr = "";

  constructor(child: ChildProcess) {
    this.child = child;
    // Not "exit": what the worker wrote before dying may not have arrived yet.
    this.closed = once(child, "close").finally(() => {
      this.isClosed = true;
    });
    child.on("message", (message: ChildWorkerMessage) => {
      this.messages.add(message.type);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString();
    });
  }

  /** Resolves once the worker has sent `type`; fails, with what it wrote, if it died first. */
  async received(type: ChildWorkerMessage["type"]) {
    await waitUntil(`the worker to send "${type}"`, async () => {
      if (this.isClosed && !this.messages.has(type)) {
        throw new Error(`The worker exited before "${type}":\n${this.stderr}`);
      }
      return this.messages.has(type);
    });
  }

  /** The death of a process: no handler runs, nothing is cleaned up. */
  async kill() {
    if (!this.isClosed) {
      this.child.kill("SIGKILL");
      await this.closed;
    }
  }
}

export interface TestEngineOptions extends Partial<Omit<EngineOptions, "db">> {
  workflows: EngineOptions["workflows"];
  /** Which roles run, or `false` for an engine the test drives by hand. All of them by default. */
  roles?: EngineRoles | false;
}

/** What an engine reports goes unseen, unless WF_TEST_LOGS is set: it is expected, here. */
const logger = process.env.WF_TEST_LOGS ? undefined : { warn() {} };

export interface HarnessOptions {
  /**
   * The clock of Postgres can be turned back, as a virtual machine's is when its host sets it
   * right: under Docker Desktop on Windows, it was seen going back by most of a second every half
   * minute. The SQL of the engine calls `clock_timestamp()` unqualified; with `pg_catalog` last in
   * its `search_path`, Postgres takes the one of `global-setup.ts`, the real clock less what
   * `turnClockBack` added up.
   */
  clockGoesBack?: boolean;
}

/** Everything a test needs, reset before each test and closed after. Call it once per file. */
export function useHarness({ clockGoesBack = false }: HarnessOptions = {}) {
  const { databaseUrl, valkeyUrl } = testUrls();
  const db = drizzle({
    connection: clockGoesBack
      ? { connectionString: databaseUrl, options: "-c search_path=wf_robustness,pg_catalog,public" }
      : databaseUrl,
  });
  const redis = createConnection(valkeyUrl);

  let engines: Engine[] = [];
  let connections: Redis[] = [];
  let workers: ChildWorker[] = [];
  let gates: Gate[] = [];

  beforeEach(async () => {
    await db.execute(
      sql`truncate wf.steps, wf.runs, wf.event_occurrences, wf.workflow_versions, wf.workflows, wf.events, wf.instances, wf_robustness.effects, wf_robustness.clock restart identity cascade`,
    );
    await redis.flushdb();
  });

  afterEach(async () => {
    // What a test left blocked must end before its engine can stop.
    for (const gate of gates) {
      gate.release();
    }
    await Promise.all(workers.map((worker) => worker.kill()));
    await Promise.allSettled(engines.map((engine) => engine.stop()));
    await Promise.allSettled(connections.map((connection) => closeConnection(connection)));
    engines = [];
    connections = [];
    workers = [];
    gates = [];
  });

  afterAll(async () => {
    await closeConnection(redis);
    await db.$client.end();
  });

  async function runOf(id: string): Promise<RunRow> {
    const [run] = await db.select().from(wfRuns).where(eq(wfRuns.id, id));
    if (!run) {
      throw new Error(`No run ${id}`);
    }
    return run;
  }

  /** Whether a condition on a run holds now, by the clock of Postgres. */
  async function holds(runId: string, condition: SQL) {
    const { rows } = await db.execute<{ holds: boolean }>(
      sql`select coalesce(${condition}, false) as holds from wf.runs where id = ${runId}`,
    );
    return rows[0]?.holds ?? false;
  }

  return {
    db,
    redis,

    /** An engine of the test, synced with the database, and started unless `roles` is false. */
    async engine({ roles, ...options }: TestEngineOptions): Promise<Engine> {
      const connection = options.connection ?? createConnection(valkeyUrl);
      connections.push(connection);
      const engine = createEngine({ ...TIMINGS, logger, ...options, db, connection });
      engines.push(engine);
      await engine.sync();
      if (roles !== false) {
        await engine.start(roles);
      }
      return engine;
    },

    /** A worker in a process of its own, running the workflows of `fixtures.ts`. */
    async spawnWorker(config: ChildWorkerConfig): Promise<ChildWorker> {
      const loader = new URL("./loader.ts", import.meta.url).href;
      const entry = fileURLToPath(new URL("./child-worker.ts", import.meta.url));
      const worker = new ChildWorker(
        spawn(process.execPath, ["--import", loader, entry], {
          env: { ...process.env, WF_ROBUSTNESS_WORKER: JSON.stringify(config) },
          stdio: ["ignore", "ignore", "pipe", "ipc"],
        }),
      );
      workers.push(worker);
      await worker.received("ready");
      return worker;
    },

    /** A gate for a test to hold a step at. Released at the end of the test, at the latest. */
    gate(): Gate {
      const gate = createGate();
      gates.push(gate);
      return gate;
    },

    runOf,

    async stepsOf(runId: string): Promise<StepRow[]> {
      return db
        .select()
        .from(wfSteps)
        .where(eq(wfSteps.runId, runId))
        .orderBy(asc(wfSteps.stepKey));
    },

    async stepOf(runId: string, stepKey: string): Promise<StepRow> {
      const steps = await this.stepsOf(runId);
      const step = steps.find((candidate) => candidate.stepKey === stepKey);
      if (!step) {
        throw new Error(
          `No step ${stepKey} in run ${runId}: ${steps.map((s) => s.stepKey).join()}`,
        );
      }
      return step;
    },

    async allRuns(): Promise<RunRow[]> {
      return db.select().from(wfRuns).orderBy(asc(wfRuns.id));
    },

    async effectsOf(name: string) {
      return db.select().from(effects).where(eq(effects.name, name)).orderBy(asc(effects.id));
    },

    async occurrencesOf(event: string) {
      return db
        .select({
          id: wfEventOccurrences.id,
          payload: wfEventOccurrences.payload,
          sourceRunId: wfEventOccurrences.sourceRunId,
          sourceStepKey: wfEventOccurrences.sourceStepKey,
          dispatchedAt: wfEventOccurrences.dispatchedAt,
        })
        .from(wfEventOccurrences)
        .innerJoin(wfEvents, eq(wfEvents.id, wfEventOccurrences.eventId))
        .where(eq(wfEvents.name, event))
        .orderBy(asc(wfEventOccurrences.id));
    },

    /** Records an emission as a table trigger does: without telling the dispatcher. */
    async insertSilently(event: string, payload: unknown) {
      await db.execute(
        sql`insert into wf.event_occurrences (event_id, payload)
            select id, ${JSON.stringify(payload)}::jsonb from wf.events where name = ${event}`,
      );
    },

    async waitForDispatch(occurrenceId: string) {
      await waitUntil(`the dispatch of ${occurrenceId}`, async () => {
        const [row] = await db
          .select({ dispatchedAt: wfEventOccurrences.dispatchedAt })
          .from(wfEventOccurrences)
          .where(eq(wfEventOccurrences.id, occurrenceId));
        return row?.dispatchedAt;
      });
    },

    /** Waits for a run to reach `status`, and gives up at once if it ends in another. */
    async waitForRun(id: string, status: RunStatus): Promise<RunRow> {
      return waitUntil(`run ${id} to be ${status}`, async () => {
        const run = await runOf(id);
        if (run.status === status) {
          return run;
        }
        if (FINAL_STATUSES.includes(run.status)) {
          throw new Error(`Run ${id} ended ${run.status}: ${JSON.stringify(run.error)}`);
        }
        return undefined;
      });
    },

    async waitUntilLeaseExpires(runId: string) {
      await waitUntil(`the lease of ${runId} to expire`, () =>
        holds(runId, sql`lease_until <= clock_timestamp()`),
      );
    },

    /** For every engine of the test, and for `holds`: what Postgres reads, not what it wrote. */
    async turnClockBack(milliseconds: number) {
      if (!clockGoesBack) {
        throw new Error("Only useHarness({ clockGoesBack: true }) can turn the clock back");
      }
      await db.execute(
        sql`insert into wf_robustness.clock (behind)
            values (${milliseconds}::double precision * interval '1 millisecond')`,
      );
    },

    async waitUntilDue(runId: string) {
      await waitUntil(`run ${runId} to be due`, () =>
        holds(runId, sql`wake_at <= clock_timestamp()`),
      );
    },

    holds,
  };
}
