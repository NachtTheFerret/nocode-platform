import { setTimeout as delay } from "node:timers/promises";

import { createConnection, defineJob } from "@repo/queue";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { Dispatcher } from "../dispatcher";
import { FaultPlan } from "../faults";
import { defineEvent, defineWorkflow } from "../registry";
import { Store } from "../store";
import { wfEvents, wfWorkflows } from "../tables";
import { testEvent, testWorkflow, TIMINGS } from "../testing/fixtures";
import { useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

const signal = testEvent("signal");
const plain = testWorkflow("plain", (ctx) => ctx.step("only", async () => "done"));

describe("what the engine is given", () => {
  const strict = defineWorkflow({
    slug: "strict",
    trigger: { type: "cron" },
    input: z.object({ id: z.int() }),
    run: async (_ctx, input) => input.id,
  });

  it("refuses an input that does not match the schema, and creates no run", async () => {
    const engine = await t.engine({ workflows: [strict], roles: false });

    await expect(engine.trigger("strict", { id: "1" })).rejects.toBeInstanceOf(z.ZodError);

    expect(await t.allRuns()).toHaveLength(0);
  });

  it("refuses a workflow it does not know", async () => {
    const engine = await t.engine({ workflows: [strict], roles: false });

    await expect(engine.trigger("nope", {})).rejects.toThrow("Unknown workflow");
  });

  it("refuses an emission whose payload does not match, or whose event it does not know", async () => {
    const typed = defineEvent("typed", z.object({ id: z.int() }));
    const engine = await t.engine({ workflows: [], events: [typed], roles: false });

    await expect(engine.emit("typed", { id: "1" })).rejects.toBeInstanceOf(z.ZodError);
    await expect(engine.emit("nope", {})).rejects.toThrow("Unknown event");

    expect(await t.occurrencesOf("typed")).toHaveLength(0);
  });

  it("fails a run triggered by an emission its input schema refuses", async () => {
    const event = testEvent("typed");
    const subscriber = defineWorkflow({
      slug: "strict-subscriber",
      trigger: { type: "event", event: "typed" },
      input: z.object({ id: z.int() }),
      run: async (_ctx, input) => input.id,
    });
    const engine = await t.engine({ workflows: [subscriber], events: [event] });

    await engine.emit("typed", { other: true });

    const [run] = await waitUntil("the run to be created", async () => {
      const runs = await t.allRuns();
      return runs.length > 0 && runs;
    });
    expect((await t.waitForRun(run?.id ?? "", "failed")).error).toMatchObject({
      name: "ZodError",
    });
  });

  it("fails a run that waits for an event nobody declared", async () => {
    const workflow = testWorkflow("lost", (ctx) => ctx.waitFor("w", "nope", { timeout: "1s" }));
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({ message: "Unknown event: nope" });
  });

  it("fails a step that calls a step inside it", async () => {
    const workflow = testWorkflow("nested", (ctx) =>
      ctx.step("outer", () => ctx.step("inner", async () => 1)),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({ message: expect.stringContaining("inside a step") });
  });
});

// Postgres cannot add much more than 290,000 years to a date: past it, the write of the engine
// fails, and the run would crash at every attempt, every lease, never failing.
describe("a duration past what Postgres can add to a date", () => {
  it.each<[string, Parameters<typeof testWorkflow>[1]]>([
    ["a sleep", (ctx) => ctx.sleep("nap", "999999999d")],
    ["a wait", (ctx) => ctx.waitFor("w", "signal", { timeout: "999999999d" })],
  ])("fails %s, instead of crashing the run", async (_name, run) => {
    const workflow = testWorkflow("forever", run);
    const engine = await t.engine({ workflows: [workflow], events: [signal], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("failed");
    expect((await t.runOf(runId)).error).toMatchObject({
      message: "Invalid duration: 999999999d",
    });
  });

  it("stops doubling the delay between attempts there", async () => {
    const workflow = testWorkflow("stubborn", (ctx) =>
      ctx.step(
        "call",
        async () => {
          throw new Error("down");
        },
        { attempts: 20, backoff: "36500d" },
      ),
    );
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    // 36500d doubled twelve times is past it: the thirteenth attempt.
    for (let attempt = 1; attempt <= 13; attempt += 1) {
      expect(await engine.execute(runId)).toBe("suspended");
      await t.db.execute(
        sql`update wf.runs set wake_at = clock_timestamp() - interval '1 second' where id = ${runId}`,
      );
    }
    expect((await t.stepOf(runId, "call")).attempts).toBe(13);
  });
});

describe("what a jsonb column cannot hold", () => {
  it.each<[string, unknown]>([
    ["a NUL character", "a\0b"],
    ["a lone surrogate", "a\uD800b"],
    ["a NUL character in a key", { "a\0b": 1 }],
  ])("fails the step that returns %s, after its attempts", async (_name, output) => {
    const workflow = testWorkflow("unstorable", (ctx) =>
      ctx.step("bad", async () => output, { attempts: 2, backoff: "1ms" }),
    );
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");
    await t.waitUntilDue(runId);
    expect(await engine.execute(runId)).toBe("failed");

    expect(await t.stepOf(runId, "bad")).toMatchObject({
      status: "failed",
      attempts: 2,
      output: null,
    });
    expect((await t.runOf(runId)).status).toBe("failed");
  });

  const UNSTORABLE = "nul\0 and \uD800 lone";
  const REPLACED = "nul� and � lone";

  it.each<[string, unknown, Record<string, string>]>([
    ["in the message of an error", new Error(UNSTORABLE), { message: REPLACED }],
    [
      "in the name of an error",
      Object.assign(new Error("boom"), { name: UNSTORABLE }),
      { name: REPLACED },
    ],
    ["in a thrown value that is no error", UNSTORABLE, { message: REPLACED }],
  ])("records the failure anyway, the characters replaced: %s", async (_where, thrown, error) => {
    const workflow = testWorkflow("unstorable", (ctx) =>
      ctx.step("bad", async () => {
        throw thrown;
      }),
    );
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("failed");

    expect((await t.stepOf(runId, "bad")).error).toMatchObject(error);
  });
});

describe("the payload of an emission", () => {
  it("may be null: it is recorded and dispatched", async () => {
    const nothing = defineEvent("nothing", z.null());
    const workflow = testWorkflow("silent", async (ctx) => {
      await ctx.emit("nothing", null);
      return "done";
    });
    const engine = await t.engine({ workflows: [workflow], events: [nothing], roles: false });

    expect(await engine.execute(await engine.trigger(workflow.slug, {}))).toBe("completed");

    expect(await engine.dispatchOnce()).toBe(1);
    const [occurrence] = await t.occurrencesOf("nothing");
    expect(occurrence?.payload).toBeNull();
    expect(occurrence?.dispatchedAt).not.toBeNull();
  });

  it("is refused when its schema changes its own output, and nothing is recorded", async () => {
    const priced = defineEvent(
      "priced",
      z.object({ amount: z.number().transform((euros) => euros * 100) }),
    );
    const engine = await t.engine({ workflows: [], events: [priced], roles: false });

    await expect(engine.emit("priced", { amount: 2 })).rejects.toThrow("changes its own output");

    expect(await t.occurrencesOf("priced")).toHaveLength(0);
  });

  it("is accepted with dates and bigints, which only the codec keeps", async () => {
    const dated = defineEvent("dated", z.object({ at: z.date(), id: z.bigint() }));
    const engine = await t.engine({ workflows: [], events: [dated], roles: false });

    await engine.emit("dated", { at: new Date(0), id: 1n });

    expect(await t.occurrencesOf("dated")).toHaveLength(1);
  });
});

describe("a run started twice", () => {
  it("is one run with one idempotency key", async () => {
    const engine = await t.engine({ workflows: [plain], roles: false });

    const first = await engine.trigger("plain", {}, { idempotencyKey: "k" });
    const second = await engine.trigger("plain", {}, { idempotencyKey: "k" });

    expect(second).toBe(first);
    expect(await t.allRuns()).toHaveLength(1);
  });

  it("is two runs of two workflows when they share an idempotency key", async () => {
    const other = testWorkflow("other", async () => "done");
    const engine = await t.engine({ workflows: [plain, other], roles: false });

    const ofPlain = await engine.trigger("plain", {}, { idempotencyKey: "k" });
    const ofOther = await engine.trigger("other", {}, { idempotencyKey: "k" });

    expect(ofOther).not.toBe(ofPlain);
    const runs = await t.allRuns();
    expect(new Set(runs.map((run) => run.workflowId)).size).toBe(2);
    // The second trigger of each finds its own run, and not the other's.
    expect(await engine.trigger("plain", {}, { idempotencyKey: "k" })).toBe(ofPlain);
    expect(await engine.trigger("other", {}, { idempotencyKey: "k" })).toBe(ofOther);
  });
});

describe("an emission from inside a step", () => {
  it("is not sent twice, and leaves the numbers of the next ones alone", async () => {
    const workflow = testWorkflow("emitter", async (ctx) => {
      await ctx.step("announce", async () => {
        await ctx.emit("signal", { n: 1 });
        return 1;
      });
      await ctx.emit("signal", { n: 2 });
      await ctx.step("next", async () => 1);
      return "done";
    });
    const plan = new FaultPlan({ point: "before-checkpoint", stepKey: "announce" });
    const engine = await t.engine({
      workflows: [workflow],
      events: [signal],
      roles: false,
      faults: plan,
    });
    const runId = await engine.trigger(workflow.slug, {});

    // Once before the checkpoint of the step: its function runs again, its emission does not.
    expect(await engine.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);
    // Once after it: the step is not run again, so it does not count its emission again.
    plan.arm({ point: "before-checkpoint", stepKey: "next" });
    expect(await engine.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");

    const payloads = (await t.occurrencesOf("signal")).map((occurrence) => occurrence.payload);
    expect(payloads).toEqual([{ n: 1 }, { n: 2 }]);
  });
});

describe("a dependency that fails", () => {
  it("does not fail the run when a write of the engine fails: another execution takes over", async () => {
    let calls = 0;
    const workflow = testWorkflow("plain", (ctx) =>
      ctx.step("only", async () => {
        calls += 1;
        return "done";
      }),
    );
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan({
        point: "before-checkpoint",
        stepKey: "only",
        action: () => {
          throw new Error("connection terminated");
        },
      }),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");
    expect((await t.runOf(runId)).status).toBe("running");

    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect(calls).toBe(2);
  });

  it("does not fail a transactional step when its checkpoint cannot be written", async () => {
    let calls = 0;
    const workflow = testWorkflow("plain", (ctx) =>
      ctx.step(
        "only",
        async () => {
          calls += 1;
          if (calls === 1) {
            // The statements of the checkpoint will be refused, with no failed statement before.
            await ctx.db.execute(sql`set local transaction_read_only = on`);
          }
          return "done";
        },
        { transactional: true },
      ),
    );
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");
    expect((await t.runOf(runId)).status).toBe("running");

    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect(calls).toBe(2);
  });

  it("does not fail a step whose function wraps a failure of the engine in its own error", async () => {
    const workflow = testWorkflow("wrapper", (ctx) =>
      ctx.step("announce", async () => {
        try {
          await ctx.emit("signal", {});
        } catch (error) {
          throw new Error("Could not announce", { cause: error });
        }
      }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [signal], roles: false });
    // Still declared in the code, gone from the catalog: the emission fails inside the engine.
    await t.db.delete(wfEvents).where(eq(wfEvents.name, "signal"));
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");

    expect((await t.stepOf(runId, "announce")).status).toBe("running");
    expect((await t.runOf(runId)).status).toBe("running");
  });

  it("still creates the run while Valkey is down, and stops without waiting for it", async () => {
    // Both are running when the stop comes: the catch-up task is failing, the dispatcher is not.
    const engine = await t.engine({
      workflows: [plain],
      connection: createConnection("redis://localhost:1"),
      roles: { worker: false, dispatcher: true, catchUp: true },
    });

    const runId = await engine.trigger("plain", {});

    expect((await t.runOf(runId)).status).toBe("pending");
    await engine.stop();
  });

  it("stops without waiting for Valkey, even with a worker", async () => {
    const engine = await t.engine({
      workflows: [plain],
      connection: createConnection("redis://localhost:1"),
    });

    // As the API that holds it (apps/api, "stops without waiting for it"): within 2 s. The 30 s
    // of a test would let a stop that waits for Valkey pass.
    const started = performance.now();
    await engine.stop();
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("says once that Valkey is down, not at each attempt to reconnect", async () => {
    const warnings: string[] = [];
    await t.engine({
      workflows: [plain],
      connection: createConnection("redis://localhost:1"),
      roles: { worker: false, dispatcher: false, catchUp: false },
      logger: { warn: (_context, message) => warnings.push(message) },
    });

    // Long enough for several attempts: too short, it could only let a mistake through.
    await delay(600);

    expect(warnings.filter((message) => message.includes("queue failed"))).toHaveLength(1);
  });
});

describe("a stop with emissions left to dispatch", () => {
  it("does not wait for the outbox to be empty, and a later dispatch finishes it", async () => {
    const plan = new FaultPlan();
    const engine = await t.engine({ workflows: [], events: [signal], roles: false, faults: plan });
    const backlog = 5;
    for (let n = 0; n < backlog; n += 1) {
      await engine.emit("signal", { n });
    }
    // From inside the first dispatch, and not awaited there: a stop waits for the pass under way.
    let stopped: Promise<void> | undefined;
    plan.arm({
      point: "dispatcher-after-commit",
      action: () => {
        stopped = engine.stop();
      },
    });

    await engine.start({ worker: false, dispatcher: true, catchUp: false });
    await waitUntil("the first dispatch", async () => plan.fired.length > 0);
    await stopped;

    const occurrences = await t.occurrencesOf("signal");
    expect(occurrences.filter((o) => o.dispatchedAt === null)).toHaveLength(backlog - 1);
    expect(await engine.dispatchOnce()).toBe(backlog - 1);
  });
});

describe("a dispatch whose wake-ups cannot be sent", () => {
  // With Valkey away, each wake waits out its delay: a backlog would hold up the pass that long
  // for each of its emissions.
  it("stops waking for the rest of its pass, and leaves the runs due for catch-up", async () => {
    const subscriber = testWorkflow("subscriber", async () => "done", {
      type: "event",
      event: "signal",
    });
    // Up before catch-up asks the queue its backlog.
    const connection = t.redis.duplicate();
    await waitUntil("Valkey", async () => connection.status === "ready");
    const engine = await t.engine({
      connection,
      workflows: [subscriber],
      events: [signal],
      roles: false,
    });
    for (let n = 0; n < 3; n += 1) {
      await engine.emit("signal", { n });
    }
    const wake = vi.fn(async () => 0);
    const dispatcher = new Dispatcher({
      store: new Store(t.db, "worker-without-valkey", TIMINGS.leaseMs, [subscriber]),
      pool: t.db.$client,
      faults: undefined,
      logger: { warn: () => undefined },
      sweepIntervalMs: TIMINGS.sweepIntervalMs,
      wake,
    });

    expect(await dispatcher.dispatchOnce()).toBe(3);

    expect(wake).toHaveBeenCalledTimes(1);
    const runs = await t.allRuns();
    expect(runs).toHaveLength(3);
    for (const run of runs) {
      expect(run.status).toBe("pending");
      expect(await t.holds(run.id, sql`wake_at <= clock_timestamp()`)).toBe(true);
    }
    expect(await engine.catchUpOnce()).toBe(3);
  });
});

describe("a transactional step that catches the failure of one of its statements", () => {
  it("fails after its attempts, and the run with it, as nothing it wrote can commit", async () => {
    let calls = 0;
    const workflow = testWorkflow("swallower", (ctx) =>
      ctx.step(
        "swallow",
        async () => {
          calls += 1;
          try {
            // This slug exists: a unique violation, which aborts the transaction of the step.
            await ctx.db
              .insert(wfWorkflows)
              .values({ slug: "swallower", name: "again", currentVersion: 1 });
          } catch {
            // What a step written to tolerate a duplicate does.
          }
          return "done";
        },
        { transactional: true, attempts: 2, backoff: "1ms" },
      ),
    );
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");
    await t.waitUntilDue(runId);
    expect(await engine.execute(runId)).toBe("failed");

    expect(calls).toBe(2);
    expect(await t.stepOf(runId, "swallow")).toMatchObject({
      status: "failed",
      attempts: 2,
      error: { message: "The step swallowed a failed statement: its transaction is aborted" },
    });
    expect((await t.runOf(runId)).status).toBe("failed");
  });
});

describe("the catalog", () => {
  it("can be synced by several processes at once", async () => {
    // Many of them, and in opposite orders: two syncs that lock rows as they come would deadlock.
    const workflows = Array.from({ length: 20 }, (_, n) =>
      testWorkflow(`workflow-${n}`, async () => "done"),
    );
    const events = Array.from({ length: 20 }, (_, n) => testEvent(`event-${n}`));
    const a = await t.engine({ workflows, events, roles: false });
    const b = await t.engine({
      workflows: workflows.toReversed(),
      events: events.toReversed(),
      roles: false,
    });

    await Promise.all([a.sync(), b.sync(), a.sync(), b.sync()]);

    expect(await t.db.select().from(wfWorkflows)).toHaveLength(20);
    expect(await t.db.select().from(wfEvents)).toHaveLength(20);
  });

  it("gives the new runs to the highest version, and keeps the code of the older", async () => {
    const version = (number: number) =>
      defineWorkflow({
        slug: "versioned",
        version: number,
        trigger: { type: "event", event: "signal" },
        input: z.unknown(),
        run: async () => number,
      });
    const older = await t.engine({ workflows: [version(1)], events: [signal], roles: false });
    const oldRunId = await older.trigger("versioned", {});
    const engine = await t.engine({
      workflows: [version(2), version(1)],
      events: [signal],
      roles: false,
    });
    await engine.emit("signal", {});

    await engine.dispatchOnce();

    const dispatched = (await t.allRuns()).find((run) => run.id !== oldRunId);
    expect(dispatched?.version).toBe(2);
    expect(await engine.execute(dispatched?.id ?? "")).toBe("completed");
    expect((await t.runOf(dispatched?.id ?? "")).output).toBe(2);
    expect(await engine.execute(oldRunId)).toBe("completed");
    expect(await t.runOf(oldRunId)).toMatchObject({ version: 1, output: 1 });
  });

  it("keeps the current version when an instance with older code starts after a newer one", async () => {
    const version = (number: number) =>
      defineWorkflow({
        slug: "rolled",
        version: number,
        trigger: { type: "event", event: "signal" },
        input: z.unknown(),
        run: async () => number,
      });
    const newer = await t.engine({
      workflows: [version(2), version(1)],
      events: [signal],
      roles: false,
    });
    // An instance of the former code, starting late in a rolling deploy.
    await t.engine({ workflows: [version(1)], events: [signal], roles: false });

    const [workflow] = await t.db.select().from(wfWorkflows).where(eq(wfWorkflows.slug, "rolled"));
    expect(workflow?.currentVersion).toBe(2);
    await newer.emit("signal", {});
    await newer.dispatchOnce();
    expect((await t.allRuns()).map((run) => run.version)).toEqual([2]);
  });

  it("creates no run for a workflow turned off, and refuses to trigger it", async () => {
    const subscriber = testWorkflow("subscriber", async () => "done", {
      type: "event",
      event: "signal",
    });
    const engine = await t.engine({ workflows: [subscriber], events: [signal], roles: false });
    await t.db
      .update(wfWorkflows)
      .set({ enabled: false })
      .where(eq(wfWorkflows.slug, "subscriber"));
    await engine.emit("signal", {});

    expect(await engine.dispatchOnce()).toBe(1);

    expect(await t.allRuns()).toHaveLength(0);
    await expect(engine.trigger("subscriber", {})).rejects.toThrow("disabled");
  });

  it("does not claim a run of a version it has no code for", async () => {
    const known = testWorkflow("plain", async () => "done");
    const older = await t.engine({ workflows: [known], roles: false });
    const runId = await older.trigger("plain", {});
    const elsewhere = await t.engine({
      workflows: [{ ...known, version: 2 }],
      roles: false,
    });

    expect(await elsewhere.execute(runId)).toBe("not-claimed");
    expect((await t.runOf(runId)).status).toBe("pending");
  });

  it("wakes its own due runs behind a batch of runs of a version it has no code for", async () => {
    const napper = (version: number) =>
      defineWorkflow({
        slug: "napper",
        version,
        trigger: { type: "cron" },
        input: z.unknown(),
        run: (ctx) => ctx.sleep("nap", "1ms"),
      });
    await t.engine({ workflows: [napper(1)], roles: false });
    // Up before catch-up asks the queue its backlog: no worker waits for it here.
    const connection = t.redis.duplicate();
    await waitUntil("Valkey", async () => connection.status === "ready");
    const engine = await t.engine({ connection, workflows: [napper(2)], roles: false });
    // A full batch of runs of version 1, due for an hour: their code is gone, as when its file
    // was removed by hand. Nothing here can run them.
    await t.db.execute(sql`
      insert into wf.runs (workflow_id, version, status, input, wake_at)
      select id, 1, 'pending', '{}'::jsonb, clock_timestamp() - interval '1 hour'
      from wf.workflows, generate_series(1, 500) where slug = 'napper'
    `);
    const runId = await engine.trigger("napper", {});
    expect(await engine.execute(runId)).toBe("suspended");
    // Its sleep is over, by a clock that cannot go back in the meantime; only catch-up wakes it.
    await t.db.execute(
      sql`update wf.runs set wake_at = clock_timestamp() - interval '1 minute' where id = ${runId}`,
    );
    await t.redis.flushdb();

    expect(await engine.catchUpOnce()).toBe(1);
    const { queue } = defineJob("wf-wake", z.unknown()).createQueue(t.redis);
    try {
      const woken = (await queue.getWaiting()).map((job) => (job.data as { runId: string }).runId);
      expect(woken).toEqual([runId]);
    } finally {
      await queue.close();
    }
  });
});
