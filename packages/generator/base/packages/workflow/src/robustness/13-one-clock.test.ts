import { defineJob } from "@repo/queue";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { FaultPlan, SimulatedCrash } from "../faults";
import { testEvent, testWorkflow } from "../testing/fixtures";
import { type TestEngineOptions, useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

const HOUR = 3_600_000;
const MINUTE = 60_000;

/** Only `Date` is wrong: the timers go on, as on a machine whose clock is off. */
function setWorkerClock(offsetMs: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + offsetMs });
}

afterEach(() => {
  vi.useRealTimers();
});

function napWorkflow(duration: "300ms" | "1s") {
  return testWorkflow("nap", async (ctx) => {
    await ctx.sleep("nap", duration);
    return "rested";
  });
}

describe("a worker whose clock is wrong", () => {
  it("does not wake a sleep before its time, its clock being ahead", async () => {
    const workflow = napWorkflow("1s");
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");

    setWorkerClock(HOUR);

    expect(await engine.execute(runId)).toBe("not-claimed");
  });

  it("wakes a sleep at its time, its clock being behind", async () => {
    const workflow = napWorkflow("300ms");
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");
    await t.waitUntilDue(runId);

    setWorkerClock(-HOUR);

    expect(await engine.execute(runId)).toBe("completed");
  });

  it("sets the end of a sleep by the clock of Postgres", async () => {
    const workflow = napWorkflow("1s");
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    setWorkerClock(HOUR);
    expect(await engine.execute(runId)).toBe("suspended");

    expect(await t.holds(runId, sql`wake_at < clock_timestamp() + interval '30 seconds'`)).toBe(
      true,
    );
  });

  it("does not take a lease that is still valid, its clock being ahead", async () => {
    const workflow = testWorkflow("crashing", (ctx) => ctx.step("only", async () => 1));
    const timings = { leaseMs: 1500, roles: false } as const;
    const holder = await t.engine({
      workflows: [workflow],
      ...timings,
      faults: new FaultPlan({ point: "before-checkpoint" }),
    });
    const other = await t.engine({ workflows: [workflow], ...timings });
    const runId = await holder.trigger(workflow.slug, {});
    expect(await holder.execute(runId)).toBe("crashed");

    setWorkerClock(HOUR);

    expect(await other.execute(runId)).toBe("not-claimed");
  });

  it("sets the end of its lease by the clock of Postgres", async () => {
    const workflow = testWorkflow("crashing", (ctx) => ctx.step("only", async () => 1));
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan({ point: "before-checkpoint" }),
    });
    const runId = await engine.trigger(workflow.slug, {});

    setWorkerClock(HOUR);
    expect(await engine.execute(runId)).toBe("crashed");

    expect(await t.holds(runId, sql`lease_until < clock_timestamp() + interval '30 seconds'`)).toBe(
      true,
    );
  });
});

/** A worker alone: no catch-up would wake again a run whose wake-up was refused. */
const WORKER_ONLY = { worker: true, dispatcher: false, catchUp: false } as const;

const paid = testEvent("order.paid");
const quick = testWorkflow("quick", (ctx) => ctx.step("only", async () => "done"));

/** A connection to Valkey that is up: an engine that sends a wake-up before would lose it. */
async function connected() {
  const connection = t.redis.duplicate();
  await waitUntil("Valkey", async () => connection.status === "ready");
  return connection;
}

/** The wake-ups that no worker has taken yet, or that one is still working on. */
async function wakeUpsLeft() {
  const { queue } = defineJob("wf-wake", z.unknown()).createQueue(t.redis);
  try {
    const counts = await queue.getJobCounts("wait", "active", "delayed");
    return (counts.wait ?? 0) + (counts.active ?? 0) + (counts.delayed ?? 0);
  } finally {
    await queue.close();
  }
}

/**
 * Each wake-up was sent when its run was due; then the clock of Postgres goes back before a worker
 * takes it, and the run looks due later than the clock. A worker alone starts after: the claim is
 * all that can wake the run.
 */
async function turnBackThenStartAWorker(
  runId: string,
  options: Pick<TestEngineOptions, "workflows" | "events">,
) {
  await t.turnClockBack(MINUTE);
  expect(await t.holds(runId, sql`wake_at > clock_timestamp()`)).toBe(true);
  await t.engine({ ...options, roles: WORKER_ONLY });
}

describe("the clock of Postgres, when it goes back", () => {
  it("wakes at once a run triggered just before", async () => {
    const producer = await t.engine({
      connection: await connected(),
      workflows: [quick],
      roles: false,
    });
    const runId = await producer.trigger(quick.slug, {});
    expect(await wakeUpsLeft()).toBe(1);

    await turnBackThenStartAWorker(runId, { workflows: [quick] });

    expect((await t.waitForRun(runId, "completed")).output).toBe("done");
  });

  it("wakes at once a run that an emission started just before", async () => {
    const invoice = testWorkflow("invoice", (ctx) => ctx.step("write", async () => "written"), {
      type: "event",
      event: "order.paid",
    });
    const producer = await t.engine({
      connection: await connected(),
      workflows: [invoice],
      events: [paid],
      roles: false,
    });
    await producer.emit("order.paid", { orderId: 1 });
    expect(await producer.dispatchOnce()).toBe(1);
    const [run] = await t.allRuns();
    expect(await wakeUpsLeft()).toBe(1);

    await turnBackThenStartAWorker(run?.id ?? "", { workflows: [invoice], events: [paid] });

    expect((await t.waitForRun(run?.id ?? "", "completed")).output).toBe("written");
  });

  it("wakes at once a wait that an emission released just before", async () => {
    const awaitPayment = testWorkflow("await-payment", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "1h" }),
    );
    const producer = await t.engine({
      connection: await connected(),
      workflows: [awaitPayment],
      events: [paid],
      roles: false,
    });
    const runId = await producer.trigger(awaitPayment.slug, {});
    expect(await producer.execute(runId)).toBe("suspended");
    await producer.emit("order.paid", { orderId: 2 });
    expect(await producer.dispatchOnce()).toBe(1);
    // That of the trigger, older than the wait, and that of the release.
    expect(await wakeUpsLeft()).toBe(2);

    await turnBackThenStartAWorker(runId, { workflows: [awaitPayment], events: [paid] });

    expect((await t.waitForRun(runId, "completed")).output).toEqual({ orderId: 2 });
  });

  it("wakes at once a run that the catch-up found due just before", async () => {
    const producer = await t.engine({
      connection: await connected(),
      workflows: [quick],
      roles: false,
      faults: new FaultPlan({ point: "before-enqueue" }),
    });
    await expect(producer.trigger(quick.slug, {})).rejects.toThrow(SimulatedCrash);
    const [run] = await t.allRuns();
    expect(await producer.catchUpOnce()).toBe(1);
    expect(await wakeUpsLeft()).toBe(1);

    await turnBackThenStartAWorker(run?.id ?? "", { workflows: [quick] });

    expect((await t.waitForRun(run?.id ?? "", "completed")).output).toBe("done");
  });

  it("does not wake a sleep before its time for a wake-up sent before the run fell asleep", async () => {
    const sleeper = testWorkflow("sleeper", async (ctx) => {
      await ctx.sleep("nap", "1h");
      return "rested";
    });
    const producer = await t.engine({
      connection: await connected(),
      workflows: [sleeper],
      roles: false,
    });
    const runId = await producer.trigger(sleeper.slug, {});
    // By hand: the wake-up of the trigger stays in the queue, from when the run was due.
    expect(await producer.execute(runId)).toBe("suspended");
    expect(await wakeUpsLeft()).toBe(1);

    await turnBackThenStartAWorker(runId, { workflows: [sleeper] });
    await waitUntil("the worker to take the wake-up", async () => (await wakeUpsLeft()) === 0);

    expect((await t.runOf(runId)).status).toBe("sleeping");
  });

  // An emission made just after the clock went back is stamped before a run created just before.
  // What came since the start of a run is decided by the order of the emissions, not by the clock.

  it("gives a wait an emission made just after, though it looks older than the run", async () => {
    const awaitPayment = testWorkflow("await-payment", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "1h" }),
    );
    const engine = await t.engine({ workflows: [awaitPayment], events: [paid], roles: false });
    const runId = await engine.trigger(awaitPayment.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");

    await t.turnClockBack(MINUTE);
    const occurrence = await engine.emit("order.paid", { orderId: 3 });
    expect(
      await t.holds(
        runId,
        sql`created_at > (select created_at from wf.event_occurrences where id = ${occurrence})`,
      ),
    ).toBe(true);
    expect(await engine.dispatchOnce()).toBe(1);

    expect(await engine.execute(runId)).toBe("completed");
    expect((await t.runOf(runId)).output).toEqual({ orderId: 3 });
  });

  // As `06-early-event` › "is consumed even if the dispatcher has not seen it yet", which failed
  // so in check-project.
  it("gives a wait an emission made just after, before the run reaches it", async () => {
    const gate = t.gate();
    const heldThenWait = testWorkflow("held-then-wait", async (ctx) => {
      await ctx.step("gate", async () => {
        await gate.hold();
        return 1;
      });
      return ctx.waitFor("paid", "order.paid", { match: { orderId: 4 }, timeout: "1h" });
    });
    const engine = await t.engine({
      workflows: [heldThenWait],
      events: [paid],
      roles: { worker: true, catchUp: true, dispatcher: false },
    });
    const runId = await engine.trigger(heldThenWait.slug, {});
    await gate.reached;

    await t.turnClockBack(MINUTE);
    await engine.emit("order.paid", { orderId: 4 });
    gate.release();

    expect((await t.waitForRun(runId, "completed")).output).toEqual({ orderId: 4 });
  });

  it("keeps the rule of created_at for a run created before the order of the emissions", async () => {
    const awaitPayment = testWorkflow("await-payment", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "1h" }),
    );
    const engine = await t.engine({ workflows: [awaitPayment], events: [paid], roles: false });
    await engine.emit("order.paid", { orderId: 5 });
    expect(await engine.dispatchOnce()).toBe(1);
    const runId = await engine.trigger(awaitPayment.slug, {});
    // As a migration leaves the runs that were there: without their place in the order. Its
    // `created_at` on the clock of the tests, as that of the emissions it is compared with.
    await t.db.execute(
      sql`update wf.runs set emissions_after = null, created_at = clock_timestamp() where id = ${runId}`,
    );

    // The emission before the run is not for it; the one after is.
    expect(await engine.execute(runId)).toBe("suspended");
    await engine.emit("order.paid", { orderId: 6 });
    expect(await engine.dispatchOnce()).toBe(1);

    expect(await engine.execute(runId)).toBe("completed");
    expect((await t.runOf(runId)).output).toEqual({ orderId: 6 });
  });
});

// Unlike that of Postgres, which its machine may set right at any time (see `TEST_CLOCK`).
describe("the clock of the tests", () => {
  it("always moves on, at the pace of a counter that nobody sets right", async () => {
    const read = async () => {
      const { rows } = await t.db.execute<{ at: string }>(
        sql`select (extract(epoch from clock_timestamp()) * 1000000)::bigint::text as at`,
      );
      return BigInt(rows[0]!.at);
    };
    const start = performance.now();
    const first = await read();
    const startedBy = performance.now();

    let last = first;
    while (performance.now() < startedBy + 1000) {
      const next = await read();
      expect(next).toBeGreaterThan(last);
      last = next;
    }

    // A tick may be late on a busy machine, never early.
    const elapsed = Number(last - first) / 1000;
    expect(elapsed).toBeGreaterThan(500);
    expect(elapsed).toBeLessThan(performance.now() - start + 500);
  });
});
