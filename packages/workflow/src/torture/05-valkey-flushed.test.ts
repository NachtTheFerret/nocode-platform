import { describe, expect, it } from "vitest";

import { FaultPlan, SimulatedCrash } from "../faults";
import { testWorkflow } from "../testing/fixtures";
import { useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

describe("4.6 #5: Valkey flushed in the middle of the execution", () => {
  it("resumes from Postgres every run that is due", async () => {
    const calls = { plain: 0, sleeper: 0, crashing: 0 };
    const plain = testWorkflow("plain", (ctx) =>
      ctx.step("only", async () => {
        calls.plain += 1;
        return 1;
      }),
    );
    const sleeper = testWorkflow("sleeper", async (ctx) => {
      await ctx.sleep("nap", "200ms");
      return ctx.step("only", async () => {
        calls.sleeper += 1;
        return 1;
      });
    });
    const crashing = testWorkflow("crashing", (ctx) =>
      ctx.step("only", async () => {
        calls.crashing += 1;
        return 1;
      }),
    );
    const workflows = [plain, sleeper, crashing];
    const plan = new FaultPlan();
    const first = await t.engine({ workflows, roles: false, faults: plan });

    // New runs whose wake-up is only in Valkey.
    const pending = await Promise.all([1, 2, 3].map(() => first.trigger(plain.slug, {})));
    // Sleeping runs.
    const sleeping = await Promise.all([1, 2].map(() => first.trigger(sleeper.slug, {})));
    for (const id of sleeping) {
      expect(await first.execute(id)).toBe("suspended");
    }
    // A run left by a dead worker.
    const orphan = await first.trigger(crashing.slug, {});
    plan.arm({ point: "before-checkpoint", runId: orphan });
    expect(await first.execute(orphan)).toBe("crashed");

    await t.redis.flushdb();
    expect(await t.redis.dbsize()).toBe(0);

    await t.engine({ workflows });
    await Promise.all([...pending, ...sleeping, orphan].map((id) => t.waitForRun(id, "completed")));

    expect(calls.plain).toBe(3);
    expect(calls.sleeper).toBe(2);
    // Run again, as its checkpoint was never written.
    expect(calls.crashing).toBe(2);
  });

  it("loses nothing when flushed under a worker that is running", async () => {
    const gate = t.latch();
    let held = 0;
    let last = 0;
    const workflow = testWorkflow("gated", async (ctx) => {
      await ctx.step("held", async () => {
        held += 1;
        await gate.opened;
        return 1;
      });
      await ctx.sleep("nap", "200ms");
      return ctx.step("last", async () => {
        last += 1;
        return "done";
      });
    });
    const engine = await t.engine({ workflows: [workflow], concurrency: 5 });
    const runIds = await Promise.all([1, 2, 3].map(() => engine.trigger(workflow.slug, {})));
    await waitUntil("the runs to reach the held step", async () => held === 3);

    await t.redis.flushdb();
    gate.open();
    await Promise.all(runIds.map((id) => t.waitForRun(id, "completed")));

    expect(held).toBe(3);
    expect(last).toBe(3);

    // And the queue still works.
    await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");
  });

  it("starts a run whose wake-up was never sent", async () => {
    const workflow = testWorkflow("plain", (ctx) => ctx.step("only", async () => "done"));
    const producer = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan({ point: "before-enqueue" }),
    });

    await expect(producer.trigger(workflow.slug, {})).rejects.toBeInstanceOf(SimulatedCrash);
    const [run] = await t.allRuns();
    expect(run?.status).toBe("pending");

    await t.engine({ workflows: [workflow] });
    expect((await t.waitForRun(run?.id ?? "", "completed")).output).toBe("done");
  });
});
