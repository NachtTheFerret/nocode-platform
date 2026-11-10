import { describe, expect, it } from "vitest";

import { FaultPlan } from "../faults";
import { testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

function twoSteps() {
  const calls = { first: 0, second: 0 };
  const workflow = testWorkflow("two-steps", async (ctx) => {
    await ctx.step("first", async () => {
      calls.first += 1;
      return 1;
    });
    await ctx.step("second", async () => {
      calls.second += 1;
      return 2;
    });
    return "done";
  });
  return { workflow, calls };
}

describe("two workers take the same run at the same time", () => {
  it("lets one of them have it, and runs each step once", async () => {
    const { workflow, calls } = twoSteps();
    const a = await t.engine({ workflows: [workflow], roles: false });
    const b = await t.engine({ workflows: [workflow], roles: false });
    const runId = await a.trigger(workflow.slug, {});

    const outcomes = await Promise.all([a.execute(runId), b.execute(runId)]);

    expect(outcomes.toSorted()).toEqual(["completed", "not-claimed"]);
    expect(calls).toEqual({ first: 1, second: 1 });
  });

  it("does nothing for a wake-up that comes after the end of the run", async () => {
    const { workflow, calls } = twoSteps();
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    await engine.execute(runId);

    expect(await engine.execute(runId)).toBe("not-claimed");
    expect(calls).toEqual({ first: 1, second: 1 });
  });

  it("lets one of them take over an expired lease", async () => {
    const { workflow, calls } = twoSteps();
    const a = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan({ point: "after-checkpoint", stepKey: "first" }),
    });
    const b = await t.engine({ workflows: [workflow], roles: false });
    const c = await t.engine({ workflows: [workflow], roles: false });
    const runId = await a.trigger(workflow.slug, {});
    expect(await a.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);

    const outcomes = await Promise.all([b.execute(runId), c.execute(runId)]);

    expect(outcomes.toSorted()).toEqual(["completed", "not-claimed"]);
    expect(calls).toEqual({ first: 1, second: 1 });
  });

  it("runs each step once when many runs are delivered several times to two workers", async () => {
    const { workflow, calls } = twoSteps();
    // This is not about expiry: on a loaded machine, the short lease of the tests would expire.
    const options = { workflows: [workflow], concurrency: 4, leaseMs: 10_000 };
    const a = await t.engine(options);
    const b = await t.engine(options);

    const runIds = await Promise.all(
      Array.from({ length: 20 }, () => a.trigger(workflow.slug, {})),
    );
    // Wake-ups that come twice, on top of those of the queue.
    const outcomes = await Promise.all(runIds.flatMap((id) => [a.execute(id), b.execute(id)]));
    await Promise.all(runIds.map((id) => t.waitForRun(id, "completed")));

    expect(outcomes).not.toContain("lease-lost");
    expect(calls).toEqual({ first: 20, second: 20 });
  });
});
