import { describe, expect, it } from "vitest";

import type { Duration } from "../context";
import { testEvent, testWorkflow } from "../testing/fixtures";
import { type Gate, useHarness } from "../testing/harness";

const t = useHarness();

const paid = testEvent("order.paid");

/** A step held by the test, then a wait for the `order.paid` of order 1. */
function heldThenWait(gate: Gate, timeout: Duration = "30s") {
  return testWorkflow("held-then-wait", async (ctx) => {
    await ctx.step("gate", async () => {
      await gate.hold();
      return 1;
    });
    return ctx.waitFor("paid", "order.paid", { match: { orderId: 1 }, timeout });
  });
}

describe("an emission before the workflow reaches its waitFor", () => {
  it("is consumed by the wait", async () => {
    const gate = t.gate();
    const workflow = heldThenWait(gate);
    const engine = await t.engine({ workflows: [workflow], events: [paid] });
    const runId = await engine.trigger(workflow.slug, {});
    await gate.reached;

    const occurrence = await engine.emit("order.paid", { orderId: 1, amount: 5 });
    await t.waitForDispatch(occurrence);
    gate.release();

    const run = await t.waitForRun(runId, "completed");
    expect(run.output).toEqual({ orderId: 1, amount: 5 });
    expect((await t.stepOf(runId, "paid")).matchedOccurrenceId).toBe(occurrence);
  });

  it("is consumed even if the dispatcher has not seen it yet", async () => {
    const gate = t.gate();
    const workflow = heldThenWait(gate);
    const engine = await t.engine({
      workflows: [workflow],
      events: [paid],
      roles: { worker: true, catchUp: true, dispatcher: false },
    });
    const runId = await engine.trigger(workflow.slug, {});
    await gate.reached;

    await engine.emit("order.paid", { orderId: 1 });
    gate.release();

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

  it("is not consumed when it is older than the run, by a dispatcher that gets to it late", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "30s" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [paid], roles: false });
    await engine.emit("order.paid", { orderId: 1 });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");

    expect(await engine.dispatchOnce()).toBe(1);

    expect((await t.runOf(runId)).status).toBe("waiting");
    const wait = await t.stepOf(runId, "paid");
    expect(wait.status).toBe("pending");
    expect(wait.matchedOccurrenceId).toBeNull();
  });

  it("is not consumed when its payload does not match", async () => {
    const gate = t.gate();
    const workflow = heldThenWait(gate, "300ms");
    const engine = await t.engine({ workflows: [workflow], events: [paid] });
    const runId = await engine.trigger(workflow.slug, {});
    await gate.reached;

    await t.waitForDispatch(await engine.emit("order.paid", { orderId: 2 }));
    gate.release();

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

  it.each<[string, Record<string, unknown>]>([
    ["a date", { at: new Date("2026-01-02T03:04:05.678Z") }],
    ["a bigint", { id: 10n }],
  ])("matches on %s, encoded as the payload is", async (_name, match) => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { match, timeout: "30s" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [paid] });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "waiting");

    const occurrence = await engine.emit("order.paid", { ...match, other: 1 });

    await t.waitForRun(runId, "completed");
    expect((await t.stepOf(runId, "paid")).matchedOccurrenceId).toBe(occurrence);
  });

  // Left out by the codec, as by JSON, the key would leave a match that every payload contains.
  it.each<[string, Record<string, unknown>]>([
    ["match.orderId", { orderId: undefined }],
    ["match.customer.id", { customer: { id: undefined } }],
  ])(
    "fails the run on a match without a value at %s, and registers no wait",
    async (path, match) => {
      const workflow = testWorkflow("wait", (ctx) =>
        ctx.waitFor("paid", "order.paid", { match, timeout: "30s" }),
      );
      const engine = await t.engine({ workflows: [workflow], events: [paid], roles: false });
      const runId = await engine.trigger(workflow.slug, {});

      expect(await engine.execute(runId)).toBe("failed");
      expect((await t.runOf(runId)).error).toMatchObject({
        message: expect.stringContaining(` ${path}:`),
      });
      expect(await t.stepsOf(runId)).toEqual([]);

      await engine.emit("order.paid", { orderId: 2 });
      expect(await engine.dispatchOnce()).toBe(1);
      expect((await t.runOf(runId)).status).toBe("failed");
      expect(await t.stepsOf(runId)).toEqual([]);
    },
  );

  it("is consumed when emitted after the run began, from a transaction opened before", async () => {
    const gate = t.gate();
    const emitter = testWorkflow("emitter", (ctx) =>
      ctx.step(
        "emit",
        async () => {
          await gate.hold();
          await ctx.emit("order.paid", { orderId: 1 });
          return 1;
        },
        { transactional: true },
      ),
    );
    const waiter = testWorkflow("waiter", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "30s" }),
    );
    const engine = await t.engine({ workflows: [emitter, waiter], events: [paid] });

    const emitterRun = await engine.trigger(emitter.slug, {});
    await gate.reached;
    const waiterRun = await engine.trigger(waiter.slug, {});
    await t.waitForRun(waiterRun, "waiting");
    gate.release();
    await t.waitForRun(emitterRun, "completed");

    const [occurrence] = await t.occurrencesOf("order.paid");
    await t.waitForDispatch(occurrence?.id ?? "");
    expect((await t.stepOf(waiterRun, "paid")).status).toBe("completed");
    expect((await t.waitForRun(waiterRun, "completed")).output).toEqual({ orderId: 1 });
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
