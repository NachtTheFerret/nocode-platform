import { describe, expect, it } from "vitest";

import { testWorkflow } from "../testing/fixtures";
import { type Latch, testEvent, useHarness } from "../testing/harness";

const t = useHarness();

const paid = testEvent("order.paid");

/** A step held by the test, then a wait for `order.paid`. */
function heldThenWait(reached: Latch, gate: Latch) {
  return testWorkflow("held-then-wait", async (ctx) => {
    await ctx.step("gate", async () => {
      reached.open();
      await gate.opened;
      return 1;
    });
    return ctx.waitFor("paid", "order.paid", { match: { orderId: 1 }, timeout: "30s" });
  });
}

describe("4.6 #6: an emission before the workflow reaches its waitFor", () => {
  it("is consumed by the wait", async () => {
    const reached = t.latch();
    const gate = t.latch();
    const workflow = heldThenWait(reached, gate);
    const engine = await t.engine({ workflows: [workflow], events: [paid] });
    const runId = await engine.trigger(workflow.slug, {});
    await reached.opened;

    const occurrence = await engine.emit("order.paid", { orderId: 1, amount: 5 });
    await t.waitForDispatch(occurrence);
    gate.open();

    const run = await t.waitForRun(runId, "completed");
    expect(run.output).toEqual({ orderId: 1, amount: 5 });
    expect((await t.stepOf(runId, "paid")).matchedOccurrenceId).toBe(occurrence);
  });

  it("is consumed even if the dispatcher has not seen it yet", async () => {
    const reached = t.latch();
    const gate = t.latch();
    const workflow = heldThenWait(reached, gate);
    const engine = await t.engine({
      workflows: [workflow],
      events: [paid],
      roles: { worker: true, catchUp: true, dispatcher: false },
    });
    const runId = await engine.trigger(workflow.slug, {});
    await reached.opened;

    await engine.emit("order.paid", { orderId: 1 });
    gate.open();

    expect((await t.waitForRun(runId, "completed")).output).toEqual({ orderId: 1 });
  });

  it("is not consumed when it is older than the run", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "300ms" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [paid] });

    await t.waitForDispatch(await engine.emit("order.paid", { orderId: 1 }));
    const runId = await engine.trigger(workflow.slug, {});

    expect((await t.waitForRun(runId, "completed")).output).toBeNull();
  });

  it("is not consumed when its payload does not match", async () => {
    const reached = t.latch();
    const gate = t.latch();
    const workflow = testWorkflow("wait", async (ctx) => {
      await ctx.step("gate", async () => {
        reached.open();
        await gate.opened;
        return 1;
      });
      return ctx.waitFor("paid", "order.paid", { match: { orderId: 1 }, timeout: "300ms" });
    });
    const engine = await t.engine({ workflows: [workflow], events: [paid] });
    const runId = await engine.trigger(workflow.slug, {});
    await reached.opened;

    await t.waitForDispatch(await engine.emit("order.paid", { orderId: 2 }));
    gate.open();

    expect((await t.waitForRun(runId, "completed")).output).toBeNull();
  });

  it("matches on what the payload contains, nested included", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { match: { customer: { id: 7 } }, timeout: "30s" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [paid] });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "waiting");

    const payload = { customer: { id: 7, name: "Ada" }, total: 3 };
    await engine.emit("order.paid", payload);

    expect((await t.waitForRun(runId, "completed")).output).toEqual(payload);
  });

  it("does not release a suspended wait with an emission that does not match", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { match: { orderId: 1 }, timeout: "30s" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [paid] });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "waiting");

    await t.waitForDispatch(await engine.emit("order.paid", { orderId: 2 }));

    expect((await t.runOf(runId)).status).toBe("waiting");
    expect((await t.stepOf(runId, "paid")).status).toBe("pending");

    await engine.emit("order.paid", { orderId: 1 });
    expect((await t.waitForRun(runId, "completed")).output).toEqual({ orderId: 1 });
  });

  it("releases a wait already suspended, the usual case", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "30s" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [paid] });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "waiting");
    expect((await t.runOf(runId)).leaseOwner).toBeNull();

    await engine.emit("order.paid", { anything: true });

    expect((await t.waitForRun(runId, "completed")).output).toEqual({ anything: true });
  });
});
