import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { FaultPlan, SimulatedCrash } from "../faults";
import { testEvent, testWorkflow } from "../testing/fixtures";
import { useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

const created = testEvent("order.created");

/**
 * The pass the start kicks is still opening its transaction when `start` returns: it would find
 * the emission itself. Too short a delay can only weaken a test, not make it fail wrongly.
 */
const PASS_OF_THE_START_MS = 200;

function subscriber(slug = "on-created") {
  return testWorkflow(slug, (ctx, input) => ctx.step("only", async () => input), {
    type: "event",
    event: "order.created",
  });
}

describe("a dispatcher interrupted, then started again", () => {
  it("has done nothing when it dies before its commit, and creates the run once after", async () => {
    const workflow = subscriber();
    const options = { workflows: [workflow], events: [created], roles: false } as const;
    const dying = await t.engine({
      ...options,
      faults: new FaultPlan({ point: "dispatcher-before-commit" }),
    });
    const occurrence = await dying.emit("order.created", { id: 1 });

    await expect(dying.dispatchOnce()).rejects.toBeInstanceOf(SimulatedCrash);

    expect(await t.allRuns()).toHaveLength(0);
    expect((await t.occurrencesOf("order.created"))[0]?.dispatchedAt).toBeNull();

    const restarted = await t.engine(options);
    expect(await restarted.dispatchOnce()).toBe(1);
    expect(await restarted.dispatchOnce()).toBe(0);

    const runs = await t.allRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.triggerOccurrenceId).toBe(occurrence);
    expect(runs[0]?.input).toEqual({ id: 1 });
  });

  it("creates no second run when it dies after its commit, and the run still starts", async () => {
    const workflow = subscriber();
    const options = { workflows: [workflow], events: [created] } as const;
    const dying = await t.engine({
      ...options,
      roles: false,
      faults: new FaultPlan({ point: "dispatcher-after-commit" }),
    });
    await dying.emit("order.created", { id: 1 });

    await expect(dying.dispatchOnce()).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await t.allRuns()).toHaveLength(1);

    await t.engine(options);
    const [run] = await t.allRuns();
    expect((await t.waitForRun(run?.id ?? "", "completed")).output).toEqual({ id: 1 });
    expect(await t.allRuns()).toHaveLength(1);
  });

  it("leaves the wait as it was when it dies before its commit", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("created", "order.created", { timeout: "30s" }),
    );
    const options = { workflows: [workflow], events: [created], roles: false } as const;
    const dying = await t.engine({
      ...options,
      faults: new FaultPlan({ point: "dispatcher-before-commit" }),
    });
    const runId = await dying.trigger(workflow.slug, {});
    expect(await dying.execute(runId)).toBe("suspended");
    const occurrence = await dying.emit("order.created", { id: 1 });

    await expect(dying.dispatchOnce()).rejects.toBeInstanceOf(SimulatedCrash);

    expect((await t.runOf(runId)).status).toBe("waiting");
    const wait = await t.stepOf(runId, "created");
    expect(wait.status).toBe("pending");
    expect(wait.matchedOccurrenceId).toBeNull();

    const restarted = await t.engine(options);
    expect(await restarted.dispatchOnce()).toBe(1);
    expect((await t.stepOf(runId, "created")).matchedOccurrenceId).toBe(occurrence);
    expect(await restarted.execute(runId)).toBe("completed");
    expect((await t.runOf(runId)).output).toEqual({ id: 1 });
  });

  it("creates each run once with two dispatchers at the same time", async () => {
    const workflow = subscriber();
    const options = { workflows: [workflow], events: [created], roles: false } as const;
    const a = await t.engine(options);
    const b = await t.engine(options);
    await Promise.all(Array.from({ length: 10 }, (_, id) => a.emit("order.created", { id })));

    const counts = await Promise.all([a.dispatchOnce(), b.dispatchOnce()]);

    expect(counts[0] + counts[1]).toBe(10);
    const runs = await t.allRuns();
    expect(runs).toHaveLength(10);
    expect(new Set(runs.map((run) => run.triggerOccurrenceId)).size).toBe(10);
  });

  it("creates one run for each workflow subscribed", async () => {
    const workflows = [subscriber("first"), subscriber("second")];
    const engine = await t.engine({ workflows, events: [created], roles: false });
    await engine.emit("order.created", { id: 1 });

    await engine.dispatchOnce();

    const runs = await t.allRuns();
    expect(runs).toHaveLength(2);
    expect(new Set(runs.map((run) => run.workflowId)).size).toBe(2);
  });

  it("is woken by a notification, without waiting for its sweep", async () => {
    const engine = await t.engine({
      workflows: [subscriber()],
      events: [created],
      roles: { dispatcher: true, worker: false, catchUp: false },
      sweepIntervalMs: 3_600_000,
    });
    await delay(PASS_OF_THE_START_MS);

    await t.waitForDispatch(await engine.emit("order.created", { id: 1 }));

    expect(await t.allRuns()).toHaveLength(1);
  });

  it("finds by its sweep an emission that no notification announced", async () => {
    await t.engine({
      workflows: [subscriber()],
      events: [created],
      roles: { dispatcher: true, worker: false, catchUp: false },
    });
    await delay(PASS_OF_THE_START_MS);

    await t.insertSilently("order.created", { id: 1 });

    await waitUntil("the sweep to create the run", async () => (await t.allRuns()).length === 1);
  });
});
