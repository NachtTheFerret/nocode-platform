import { describe, expect, it } from "vitest";

import { testEvent, testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

const ping = testEvent("ping");

describe("a waitFor that expires", () => {
  it("returns null, and the workflow goes on", async () => {
    let after = 0;
    const workflow = testWorkflow("wait", async (ctx) => {
      const got = await ctx.waitFor("ping", "ping", { timeout: "300ms" });
      await ctx.step("after", async () => {
        after += 1;
        return 1;
      });
      return { got };
    });
    const engine = await t.engine({ workflows: [workflow], events: [ping] });
    const runId = await engine.trigger(workflow.slug, {});

    const run = await t.waitForRun(runId, "completed");

    expect(run.output).toEqual({ got: null });
    expect(after).toBe(1);
    const wait = await t.stepOf(runId, "ping");
    expect(wait.status).toBe("completed");
    expect(wait.matchedOccurrenceId).toBeNull();
    expect(Number(wait.finishedAt)).toBeGreaterThanOrEqual(Number(wait.wakeAt));
  });

  it("does not expire before its time", async () => {
    const workflow = testWorkflow("wait", (ctx) => ctx.waitFor("ping", "ping", { timeout: "1s" }));
    const engine = await t.engine({ workflows: [workflow], events: [ping], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");
    const run = await t.runOf(runId);
    expect(run.status).toBe("waiting");
    expect(run.wakeAt).toEqual((await t.stepOf(runId, "ping")).wakeAt);
    expect(await engine.execute(runId)).toBe("not-claimed");

    await t.waitUntilDue(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect((await t.runOf(runId)).output).toBeNull();
  });

  it("leaves a late emission to the next wait", async () => {
    const gate = t.gate();
    const workflow = testWorkflow("wait", async (ctx) => {
      const first = await ctx.waitFor("first", "ping", { timeout: "300ms" });
      await ctx.step("gate", async () => {
        await gate.hold();
        return 1;
      });
      const second = await ctx.waitFor("second", "ping", { timeout: "30s" });
      return { first, second };
    });
    const engine = await t.engine({ workflows: [workflow], events: [ping] });
    const runId = await engine.trigger(workflow.slug, {});
    await gate.reached;

    const occurrence = await engine.emit("ping", { n: 1 });
    await t.waitForDispatch(occurrence);
    gate.release();

    expect((await t.waitForRun(runId, "completed")).output).toEqual({
      first: null,
      second: { n: 1 },
    });
    expect((await t.stepOf(runId, "first")).matchedOccurrenceId).toBeNull();
    expect((await t.stepOf(runId, "second")).matchedOccurrenceId).toBe(occurrence);
  });

  // Out of time, and its worker is not back yet: the step is still pending, only the rule decides.
  it.each([
    ["the worker that comes back", false],
    ["the dispatcher, before that worker", true],
  ])("is not released by an emission after its timeout: %s", async (_by, dispatched) => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("ping", "ping", { timeout: "300ms" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [ping], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");
    await t.waitUntilDue(runId);

    await engine.emit("ping", { n: 1 });
    if (dispatched) {
      expect(await engine.dispatchOnce()).toBe(1);
    }

    expect(await engine.execute(runId)).toBe("completed");
    expect((await t.runOf(runId)).output).toBeNull();
    expect((await t.stepOf(runId, "ping")).matchedOccurrenceId).toBeNull();
  });

  it("changes nothing for an emission after the end of the run", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("ping", "ping", { timeout: "300ms" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [ping] });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "completed");

    await t.waitForDispatch(await engine.emit("ping", { n: 1 }));

    expect((await t.runOf(runId)).output).toBeNull();
    expect((await t.stepOf(runId, "ping")).matchedOccurrenceId).toBeNull();
  });
});
