import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { FaultPlan, type FaultPoint } from "../faults";
import { testWorkflow } from "../testing/fixtures";
import { testEvent, useHarness } from "../testing/harness";

const t = useHarness();

const paid = testEvent("order.paid");

/**
 * Between the steps of a waitFor, an emission can come and be dispatched. The timeout is far off:
 * if the emission is lost, the run does not end within the test.
 */
describe("an emission that arrives while a waitFor is being set up", () => {
  it.each<[string, FaultPoint]>([
    ["while the wait registers", "wait-registering"],
    ["after the wait is registered, before the run suspends", "before-suspend"],
  ])("is not lost %s", async (_when, point) => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "60s" }),
    );
    const plan = new FaultPlan();
    const engine = await t.engine({ workflows: [workflow], events: [paid], faults: plan });
    plan.arm({
      point,
      action: async () => {
        const occurrence = await engine.emit("order.paid", { n: 1 });
        // Not until the dispatch: the wait may hold a lock that the dispatcher waits for.
        await Promise.race([t.waitForDispatch(occurrence).catch(() => {}), delay(300)]);
      },
    });

    const runId = await engine.trigger(workflow.slug, {});

    expect((await t.waitForRun(runId, "completed")).output).toEqual({ n: 1 });
    expect(plan.fired.map((fault) => fault.point)).toEqual([point]);
  });
});
