import { describe, expect, it } from "vitest";

import { FaultPlan } from "../faults";
import { testWorkflow } from "../testing/fixtures";
import { testEvent, useHarness } from "../testing/harness";

const t = useHarness();

const ping = testEvent("ping");

/** Two successive waits on the same event: the second gives up quickly. */
function twoWaits() {
  return testWorkflow("two-waits", async (ctx) => {
    const first = await ctx.waitFor("first", "ping", { timeout: "30s" });
    await ctx.step("between", async () => 1);
    const second = await ctx.waitFor("second", "ping", { timeout: "300ms" });
    return { first, second };
  });
}

describe("4.6 #7: two successive waitFor on the same event, a single emission", () => {
  it("releases only the first", async () => {
    const workflow = twoWaits();
    const engine = await t.engine({ workflows: [workflow], events: [ping] });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "waiting");

    const occurrence = await engine.emit("ping", { n: 1 });

    const run = await t.waitForRun(runId, "completed");
    expect(run.output).toEqual({ first: { n: 1 }, second: null });
    expect((await t.stepOf(runId, "first")).matchedOccurrenceId).toBe(occurrence);
    expect((await t.stepOf(runId, "second")).matchedOccurrenceId).toBeNull();
  });

  it("releases only the first when the emission came before both", async () => {
    const reached = t.latch();
    const gate = t.latch();
    const workflow = testWorkflow("two-waits", async (ctx) => {
      await ctx.step("gate", async () => {
        reached.open();
        await gate.opened;
        return 1;
      });
      const first = await ctx.waitFor("first", "ping", { timeout: "30s" });
      const second = await ctx.waitFor("second", "ping", { timeout: "300ms" });
      return { first, second };
    });
    const engine = await t.engine({ workflows: [workflow], events: [ping] });
    const runId = await engine.trigger(workflow.slug, {});
    await reached.opened;

    await t.waitForDispatch(await engine.emit("ping", { n: 1 }));
    gate.open();

    expect((await t.waitForRun(runId, "completed")).output).toEqual({
      first: { n: 1 },
      second: null,
    });
  });

  it("gives two early emissions to the two waits, oldest first", async () => {
    const reached = t.latch();
    const gate = t.latch();
    const workflow = testWorkflow("two-waits", async (ctx) => {
      await ctx.step("gate", async () => {
        reached.open();
        await gate.opened;
        return 1;
      });
      const first = await ctx.waitFor("first", "ping", { timeout: "30s" });
      const second = await ctx.waitFor("second", "ping", { timeout: "30s" });
      return { first, second };
    });
    const engine = await t.engine({ workflows: [workflow], events: [ping] });
    const runId = await engine.trigger(workflow.slug, {});
    await reached.opened;

    await t.waitForDispatch(await engine.emit("ping", { n: 1 }));
    await t.waitForDispatch(await engine.emit("ping", { n: 2 }));
    gate.open();

    expect((await t.waitForRun(runId, "completed")).output).toEqual({
      first: { n: 1 },
      second: { n: 2 },
    });
  });

  it("does not release the second when the dispatcher comes after the first took it", async () => {
    const workflow = twoWaits();
    const engine = await t.engine({ workflows: [workflow], events: [ping], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    const occurrence = await engine.emit("ping", { n: 1 });

    // Its waitFor finds the emission by itself, then the run suspends on the second wait.
    expect(await engine.execute(runId)).toBe("suspended");
    expect((await t.stepOf(runId, "first")).matchedOccurrenceId).toBe(occurrence);

    expect(await engine.dispatchOnce()).toBe(1);

    const second = await t.stepOf(runId, "second");
    expect(second.status).toBe("pending");
    expect(second.matchedOccurrenceId).toBeNull();
  });

  it("releases a wait of each run: the limit is per run", async () => {
    const workflow = testWorkflow("one-wait", (ctx) =>
      ctx.waitFor("only", "ping", { timeout: "30s" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [ping] });
    const runIds = await Promise.all([1, 2].map(() => engine.trigger(workflow.slug, {})));
    await Promise.all(runIds.map((id) => t.waitForRun(id, "waiting")));

    await engine.emit("ping", { n: 1 });

    const runs = await Promise.all(runIds.map((id) => t.waitForRun(id, "completed")));
    expect(runs.map((run) => run.output)).toEqual([{ n: 1 }, { n: 1 }]);
  });

  it("does not give the emission again to the second wait after a crash", async () => {
    const workflow = twoWaits();
    const engine = await t.engine({
      workflows: [workflow],
      events: [ping],
      faults: new FaultPlan({ point: "before-checkpoint", stepKey: "between" }),
    });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "waiting");

    await engine.emit("ping", { n: 1 });

    expect((await t.waitForRun(runId, "completed")).output).toEqual({
      first: { n: 1 },
      second: null,
    });
  });
});
