import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { FaultPlan } from "../faults";
import { testEvent, testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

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

describe("two successive waitFor on the same event, a single emission", () => {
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
    const gate = t.gate();
    const workflow = testWorkflow("two-waits", async (ctx) => {
      await ctx.step("gate", async () => {
        await gate.hold();
        return 1;
      });
      const first = await ctx.waitFor("first", "ping", { timeout: "30s" });
      const second = await ctx.waitFor("second", "ping", { timeout: "300ms" });
      return { first, second };
    });
    const engine = await t.engine({ workflows: [workflow], events: [ping] });
    const runId = await engine.trigger(workflow.slug, {});
    await gate.reached;

    await t.waitForDispatch(await engine.emit("ping", { n: 1 }));
    gate.release();

    expect((await t.waitForRun(runId, "completed")).output).toEqual({
      first: { n: 1 },
      second: null,
    });
  });

  it("gives two early emissions to the two waits, oldest first", async () => {
    const gate = t.gate();
    const workflow = testWorkflow("two-waits", async (ctx) => {
      await ctx.step("gate", async () => {
        await gate.hold();
        return 1;
      });
      const first = await ctx.waitFor("first", "ping", { timeout: "30s" });
      const second = await ctx.waitFor("second", "ping", { timeout: "30s" });
      return { first, second };
    });
    const engine = await t.engine({ workflows: [workflow], events: [ping] });
    const runId = await engine.trigger(workflow.slug, {});
    await gate.reached;

    await t.waitForDispatch(await engine.emit("ping", { n: 1 }));
    await t.waitForDispatch(await engine.emit("ping", { n: 2 }));
    gate.release();

    expect((await t.waitForRun(runId, "completed")).output).toEqual({
      first: { n: 1 },
      second: { n: 2 },
    });
  });

  it("gives two emissions to two successive waits in the order they came, the clock gone back between them", async () => {
    const workflow = testWorkflow("two-waits", async (ctx) => {
      const first = await ctx.waitFor("first", "ping", { timeout: "30s" });
      const second = await ctx.waitFor("second", "ping", { timeout: "30s" });
      return { first, second };
    });
    const engine = await t.engine({ workflows: [workflow], events: [ping], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");

    const older = await engine.emit("ping", { n: 1 });
    const newer = await engine.emit("ping", { n: 2 });
    // The clock of Postgres went back between them: the newer one says it came first.
    await t.db.execute(
      sql`update wf.event_occurrences set created_at = (select created_at - interval '1 second' from wf.event_occurrences where id = ${older}) where id = ${newer}`,
    );

    // Both in one go, oldest first: the first wait gets the older, the second finds the newer.
    expect(await engine.dispatchOnce()).toBe(2);
    expect((await t.stepOf(runId, "first")).matchedOccurrenceId).toBe(older);
    expect(await engine.execute(runId)).toBe("completed");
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

  it("gives an early emission to a wait of each run, one run after the other", async () => {
    const workflow = testWorkflow("one-wait", (ctx) =>
      ctx.waitFor("only", "ping", { timeout: "30s" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [ping], roles: false });
    const first = await engine.trigger(workflow.slug, {});
    const second = await engine.trigger(workflow.slug, {});
    const occurrence = await engine.emit("ping", { n: 1 });

    expect(await engine.execute(first)).toBe("completed");
    expect(await engine.execute(second)).toBe("completed");

    expect((await t.stepOf(first, "only")).matchedOccurrenceId).toBe(occurrence);
    expect((await t.stepOf(second, "only")).matchedOccurrenceId).toBe(occurrence);
  });

  it("releases the wait of a run after another run has taken the emission by itself", async () => {
    const workflow = testWorkflow("one-wait", (ctx) =>
      ctx.waitFor("only", "ping", { timeout: "30s" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [ping], roles: false });
    const finder = await engine.trigger(workflow.slug, {});
    const waiter = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(waiter)).toBe("suspended");
    const occurrence = await engine.emit("ping", { n: 1 });
    expect(await engine.execute(finder)).toBe("completed");

    expect(await engine.dispatchOnce()).toBe(1);

    expect((await t.stepOf(waiter, "only")).matchedOccurrenceId).toBe(occurrence);
    expect(await engine.execute(waiter)).toBe("completed");
  });

  it("does not give the emission again to the second wait after a crash", async () => {
    const workflow = twoWaits();
    const plan = new FaultPlan({ point: "before-checkpoint", stepKey: "between" });
    const engine = await t.engine({ workflows: [workflow], events: [ping], faults: plan });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "waiting");

    await engine.emit("ping", { n: 1 });

    expect((await t.waitForRun(runId, "completed")).output).toEqual({
      first: { n: 1 },
      second: null,
    });
    expect(plan.fired).toHaveLength(1);
  });
});
