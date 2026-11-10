import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createAdmin } from "./admin";
import { testEvent, testWorkflow } from "./testing/fixtures";
import { useHarness } from "./testing/harness";

const t = useHarness();

/** A step that gives a date and a bigint, then a long sleep: the run stays asleep. */
const ship = testWorkflow("ship", async (ctx, input) => {
  const label = await ctx.step(
    "label",
    async () => ({ at: new Date("2026-01-02T03:04:05.000Z"), id: 10n }),
    { input: () => input },
  );
  await ctx.sleep("nap", "1h");
  return label;
});
const other = testWorkflow("other", async () => 1);
const paid = testEvent("order.paid");
const awaitPayment = testWorkflow("await-payment", (ctx) =>
  ctx.waitFor("paid", "order.paid", { match: { orderId: 1 }, timeout: "1h" }),
);

async function engine() {
  return t.engine({ workflows: [ship, other, awaitPayment], events: [paid], roles: false });
}

describe("the reads of the admin API", () => {
  it("lists the workflows, their versions and their runs by status", async () => {
    const wf = await engine();
    const asleep = await wf.trigger(ship.slug, { order: 1 });
    await wf.trigger(ship.slug, { order: 2 });
    await wf.trigger(other.slug, {});
    await wf.execute(asleep);

    const workflows = await createAdmin(t.db).workflows();

    expect(workflows.map((workflow) => workflow.slug)).toEqual(["await-payment", "other", "ship"]);
    expect(workflows.find((workflow) => workflow.slug === "ship")).toMatchObject({
      enabled: true,
      currentVersion: 1,
      versions: [{ version: 1, status: "active", trigger: "cron" }],
      runs: { pending: 1, sleeping: 1 },
    });
    expect(workflows.find((workflow) => workflow.slug === "await-payment")?.runs).toEqual({});
  });

  it("pages the runs, the most recent first", async () => {
    const wf = await engine();
    const ids = [];
    for (const order of [1, 2, 3]) {
      ids.push(await wf.trigger(ship.slug, { order }));
    }
    const admin = createAdmin(t.db);

    const first = await admin.runs({ limit: 2 });
    const second = await admin.runs({ limit: 2, after: first.next ?? undefined });

    expect(first.runs.map((run) => run.id)).toEqual([ids[2], ids[1]]);
    expect(first.next).toBe(ids[1]);
    expect(second.runs.map((run) => run.id)).toEqual([ids[0]]);
    expect(second.next).toBeNull();
    expect(first.runs[0]).toMatchObject({ workflow: "ship", version: 1, status: "pending" });
  });

  it("filters the runs by workflow and by status", async () => {
    const wf = await engine();
    const asleep = await wf.trigger(ship.slug, {});
    await wf.trigger(ship.slug, {});
    const elsewhere = await wf.trigger(other.slug, {});
    await wf.execute(asleep);
    const admin = createAdmin(t.db);

    expect((await admin.runs({ workflow: other.slug, limit: 10 })).runs.map((r) => r.id)).toEqual([
      elsewhere,
    ]);
    expect((await admin.runs({ status: "sleeping", limit: 10 })).runs.map((r) => r.id)).toEqual([
      asleep,
    ]);
    expect((await admin.runs({ workflow: "nothing", limit: 10 })).runs).toEqual([]);
  });

  it("reads a run and its timeline, without what the steps hold", async () => {
    const wf = await engine();
    const id = await wf.trigger(ship.slug, { order: 7 });
    await wf.execute(id);

    const run = await createAdmin(t.db).run(id);

    expect(run).toMatchObject({ id, workflow: "ship", status: "sleeping", input: { order: 7 } });
    expect(run?.wakeAt).toBeInstanceOf(Date);
    expect(run?.steps.map((step) => [step.key, step.kind, step.status, step.attempts])).toEqual([
      ["label", "step", "completed", 1],
      ["nap", "sleep", "pending", 0],
    ]);
    expect(run?.steps[0]).not.toHaveProperty("output");
    expect(run?.truncated).toBe(false);
  });

  it("reads one step, with what it worked on and what it gave, as plain JSON", async () => {
    const wf = await engine();
    const id = await wf.trigger(ship.slug, { order: 7 });
    await wf.execute(id);

    const step = await createAdmin(t.db).step(id, "label");

    expect(step).toMatchObject({
      key: "label",
      status: "completed",
      input: { order: 7 },
      output: { at: "2026-01-02T03:04:05.000Z", id: "10" },
      error: null,
      event: null,
    });
  });

  it("reads a wait with its event and what the payload must hold", async () => {
    const wf = await engine();
    const id = await wf.trigger(awaitPayment.slug, {});
    await wf.execute(id);

    const step = await createAdmin(t.db).step(id, "paid");

    expect(step).toMatchObject({ kind: "wait", status: "pending", event: "order.paid" });
    expect(step?.match).toEqual({ orderId: 1 });
  });

  it("finds no run and no step that does not exist", async () => {
    const wf = await engine();
    const id = await wf.trigger(other.slug, {});
    const admin = createAdmin(t.db);

    expect(await admin.run(randomUUID())).toBeUndefined();
    expect(await admin.step(id, "nothing")).toBeUndefined();
  });
});
