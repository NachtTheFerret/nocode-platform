import { describe, expect, it } from "vitest";

import { FaultPlan } from "../faults";
import { napWorkflow, testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

function countingNap(duration: "300ms" | "1s" = "300ms") {
  const calls = { before: 0, after: 0 };
  const workflow = testWorkflow("nap", async (ctx) => {
    await ctx.step("before", async () => {
      calls.before += 1;
      return 1;
    });
    await ctx.sleep("nap", duration);
    await ctx.step("after", async () => {
      calls.after += 1;
      return 2;
    });
    return "rested";
  });
  return { workflow, calls };
}

describe("4.6 #2: a crash during a sleep", () => {
  it("wakes the run at its time, after the worker was killed and another started", async () => {
    const doomed = await t.spawnWorker({ workerId: "doomed" });
    const producer = await t.engine({ workflows: [napWorkflow], roles: false });
    const runId = await producer.trigger(napWorkflow.slug, {});

    await t.waitForRun(runId, "sleeping", 20_000);
    await doomed.kill();
    const nap = await t.stepOf(runId, "nap");

    await t.spawnWorker({ workerId: "survivor" });
    const run = await t.waitForRun(runId, "completed", 20_000);

    expect(run.output).toBe("rested");
    const after = await t.stepOf(runId, "after");
    expect(nap.wakeAt).toBeInstanceOf(Date);
    expect(Number(after.startedAt)).toBeGreaterThanOrEqual(Number(nap.wakeAt));
    expect(await t.effectsOf("before")).toHaveLength(1);
    expect(await t.effectsOf("after")).toHaveLength(1);
  });

  it("does not wake before its time", async () => {
    const { workflow, calls } = countingNap("1s");
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");
    expect((await t.runOf(runId)).status).toBe("sleeping");
    expect(await engine.execute(runId)).toBe("not-claimed");
    expect(calls.after).toBe(0);

    await t.waitUntilDue(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect(calls).toEqual({ before: 1, after: 1 });
  });

  it("gives the lease back while it sleeps, and keeps the wake-up on the run", async () => {
    const { workflow } = countingNap();
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    await engine.execute(runId);

    const run = await t.runOf(runId);
    expect(run.leaseOwner).toBeNull();
    expect(run.wakeAt).toEqual((await t.stepOf(runId, "nap")).wakeAt);
  });

  it("does not start the sleep over when the worker crashes on waking", async () => {
    const { workflow, calls } = countingNap();
    const plan = new FaultPlan();
    const engine = await t.engine({ workflows: [workflow], roles: false, faults: plan });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");
    const { wakeAt } = await t.stepOf(runId, "nap");
    await t.waitUntilDue(runId);

    plan.arm({ point: "after-claim" });
    expect(await engine.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);

    expect(await engine.execute(runId)).toBe("completed");
    expect((await t.stepOf(runId, "nap")).wakeAt).toEqual(wakeAt);
    expect(calls).toEqual({ before: 1, after: 1 });
  });

  it("is not lost when the worker crashes just before suspending", async () => {
    const { workflow, calls } = countingNap();
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan({ point: "before-suspend", stepKey: "nap" }),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);

    expect(await engine.execute(runId)).toBe("suspended");
    await t.waitUntilDue(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect(calls).toEqual({ before: 1, after: 1 });
  });
});
