import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FaultPlan } from "../faults";
import { testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

const HOUR = 3_600_000;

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
