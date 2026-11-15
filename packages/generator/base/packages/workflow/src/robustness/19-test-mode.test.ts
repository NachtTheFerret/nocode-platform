import { describe, expect, it } from "vitest";

import { TestTools } from "../test-tools";
import { testEvent, testWorkflow } from "../testing/fixtures";
import { useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

const ping = testEvent("ping");

/** Three steps that count how many times they ran, by key. */
function counted(slug: string) {
  const ran: string[] = [];
  const workflow = testWorkflow(slug, async (ctx) => {
    const order = await ctx.step(
      "first",
      async () => {
        ran.push("first");
        return 1;
      },
      { input: () => ({ order: 7 }) },
    );
    await ctx.step("label", async () => {
      ran.push("label");
      return order + 1;
    });
    return ctx.step("last", async () => {
      ran.push("last");
      return "done";
    });
  });
  return { ran, workflow };
}

describe("a breakpoint of the test mode", () => {
  it("stops the run before its step, with what the step is about to work on, until it is let go on", async () => {
    const tools = new TestTools();
    const { ran, workflow } = counted("break");
    tools.setBreakpoints([{ workflow: workflow.slug, step: "first" }]);
    const engine = await t.engine({ workflows: [workflow], testTools: tools });
    const runId = await engine.trigger(workflow.slug, {});

    const paused = await t.waitForRun(runId, "paused");
    expect(paused.wakeAt).toBeNull();
    expect(paused.leaseOwner).toBeNull();
    const step = await t.stepOf(runId, "first");
    expect(step).toMatchObject({ status: "pending", input: { order: 7 }, wakeAt: null });
    expect(ran).toEqual([]);

    expect(await engine.test!.resume(runId)).toBe(true);
    const run = await t.waitForRun(runId, "completed");
    expect(run.output).toBe("done");
    expect(ran).toEqual(["first", "label", "last"]);
    // Once: a run that is not paused is not let go on.
    expect(await engine.test!.resume(runId)).toBe(false);
  });

  it("goes step by step: each one stops the run before the next", async () => {
    const tools = new TestTools();
    const { ran, workflow } = counted("step-by-step");
    tools.setBreakpoints([{ workflow: workflow.slug, step: "first" }]);
    const engine = await t.engine({ workflows: [workflow], testTools: tools });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "paused");

    expect(await engine.test!.resume(runId, { step: true })).toBe(true);
    await waitUntil(
      "the stop before label",
      async () => (await t.runOf(runId)).status === "paused" && ran.length === 1,
    );
    expect((await t.stepOf(runId, "label")).status).toBe("pending");

    expect(await engine.test!.resume(runId)).toBe(true);
    await t.waitForRun(runId, "completed");
    expect(ran).toEqual(["first", "label", "last"]);
  });

  it("stops the runs of its workflow only, and no more once it is taken away", async () => {
    const tools = new TestTools();
    const one = counted("one");
    const other = counted("other");
    tools.setBreakpoints([{ workflow: one.workflow.slug, step: "label" }]);
    const engine = await t.engine({
      workflows: [one.workflow, other.workflow],
      testTools: tools,
    });
    const stopped = await engine.trigger(one.workflow.slug, {});
    const free = await engine.trigger(other.workflow.slug, {});

    await t.waitForRun(free, "completed");
    await t.waitForRun(stopped, "paused");
    tools.setBreakpoints([]);
    const next = await engine.trigger(one.workflow.slug, {});
    await t.waitForRun(next, "completed");
    expect(tools.listBreakpoints()).toEqual([]);
  });

  it("keeps the run paused when the app restarts, and the app that starts again lets it go on", async () => {
    const tools = new TestTools();
    const { ran, workflow } = counted("restart");
    tools.setBreakpoints([{ workflow: workflow.slug, step: "label" }]);
    const before = await t.engine({ workflows: [workflow], testTools: tools });
    const runId = await before.trigger(workflow.slug, {});
    await t.waitForRun(runId, "paused");
    await before.stop();

    // A new process: its breakpoints are those the console sends again.
    const again = new TestTools();
    again.setBreakpoints([{ workflow: workflow.slug, step: "label" }]);
    const after = await t.engine({ workflows: [workflow], testTools: again });
    expect((await t.runOf(runId)).status).toBe("paused");

    expect(await after.test!.resume(runId)).toBe(true);
    await t.waitForRun(runId, "completed");
    expect(ran).toEqual(["first", "label", "last"]);
  });

  it("is not in an engine made without the tools", async () => {
    const { workflow } = counted("production");
    const engine = await t.engine({ workflows: [workflow] });
    expect(engine.test).toBeUndefined();
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "completed");
  });
});

describe("« Avancer le temps »", () => {
  it("ends a sleep of an hour now", async () => {
    const workflow = testWorkflow("nap", async (ctx) => {
      await ctx.sleep("cool_down", "1h");
      return "woke";
    });
    const engine = await t.engine({ workflows: [workflow], testTools: new TestTools() });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "sleeping");

    expect(await engine.test!.advance(runId)).toBe(true);
    const run = await t.waitForRun(runId, "completed");
    expect(run.output).toBe("woke");
    expect((await t.stepOf(runId, "cool_down")).status).toBe("completed");
  });

  it("ends a wait as it times out", async () => {
    const workflow = testWorkflow("delivery", (ctx) =>
      ctx.waitFor("delivered", "ping", { timeout: "7d" }),
    );
    const engine = await t.engine({
      workflows: [workflow],
      events: [ping],
      testTools: new TestTools(),
    });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "waiting");

    expect(await engine.test!.advance(runId)).toBe(true);
    const run = await t.waitForRun(runId, "completed");
    expect(run.output).toBeNull();
  });

  it("does nothing to a run that does not sleep nor wait", async () => {
    const { workflow } = counted("busy");
    const engine = await t.engine({ workflows: [workflow], testTools: new TestTools() });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "completed");

    expect(await engine.test!.advance(runId)).toBe(false);
  });
});

describe("the runs an engine owns", () => {
  it("are those of its workflows, at a version it has the code for", async () => {
    const { workflow } = counted("mine");
    const theirs = counted("theirs");
    const engine = await t.engine({ workflows: [workflow], testTools: new TestTools() });
    const other = await t.engine({ workflows: [theirs.workflow], roles: false });
    const mine = await engine.trigger(workflow.slug, {});
    const notMine = await other.trigger(theirs.workflow.slug, {});

    expect(await engine.owns(mine)).toBe(true);
    expect(await engine.owns(notMine)).toBe(false);
    expect(await engine.owns("0198f0b2-0000-7000-8000-000000000999")).toBe(false);
  });
});
