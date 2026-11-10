import { defineJob } from "@repo/queue";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { testEvent, testWorkflow } from "../testing/fixtures";
import { type TestEngineOptions, useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

const paid = testEvent("order.paid");

/** The workflow of the shop. */
const order = testWorkflow("order", async (ctx) => ctx.step("take", async () => "taken"));
/** The workflows of billing: one started by the event of the shop, one that waits for it. */
const invoice = testWorkflow("invoice", async (ctx) => ctx.step("write", async () => "written"), {
  type: "event",
  event: "order.paid",
});
const awaitPayment = testWorkflow("await-payment", (ctx) =>
  ctx.waitFor("paid", "order.paid", { timeout: "30s" }),
);

/** The wake-ups no worker has taken yet, in a queue named as an operator sees it in Valkey. */
async function waiting(name: string) {
  const { queue } = defineJob(name, z.unknown()).createQueue(t.redis);
  try {
    return await queue.getWaitingCount();
  } finally {
    await queue.close();
  }
}

/** A connection to Valkey that is up: a test may then wake by hand, with no worker started. */
async function connected() {
  const connection = t.redis.duplicate();
  await waitUntil("Valkey", async () => connection.status === "ready");
  return connection;
}

/** Two apps on one database, each with its own workflows. */
async function apps(
  roles: { shop?: TestEngineOptions["roles"]; billing?: TestEngineOptions["roles"] } = {},
) {
  const shop = await t.engine({
    app: "shop",
    connection: await connected(),
    workflows: [order],
    events: [paid],
    roles: roles.shop ?? false,
  });
  const billing = await t.engine({
    app: "billing",
    connection: await connected(),
    workflows: [invoice, awaitPayment],
    events: [paid],
    roles: roles.billing ?? false,
  });
  return { shop, billing };
}

describe("several apps on one database", () => {
  it("wake their runs through queues apart", async () => {
    const { shop, billing } = await apps();

    await billing.trigger(awaitPayment.slug, {});
    await shop.trigger(order.slug, {});

    expect([
      await waiting("wf-wake-shop"),
      await waiting("wf-wake-billing"),
      await waiting("wf-wake"),
    ]).toEqual([1, 1, 0]);
  });

  it("keeps the queue of an engine that names no app", async () => {
    const engine = await t.engine({
      connection: await connected(),
      workflows: [order],
      roles: false,
    });

    await engine.trigger(order.slug, {});

    expect(await waiting("wf-wake")).toBe(1);
  });

  it("each wakes the due runs of its own workflows only", async () => {
    const { shop, billing } = await apps();
    const runId = await billing.trigger(awaitPayment.slug, {});

    expect(await shop.catchUpOnce()).toBe(0);
    expect(await billing.catchUpOnce()).toBe(1);
    expect(await shop.execute(runId)).toBe("not-claimed");
    expect(await billing.execute(runId)).toBe("suspended");
  });

  it("each takes back the expired leases of its own workflows only", async () => {
    const { shop, billing } = await apps();
    const runId = await billing.trigger(awaitPayment.slug, {});
    await t.db.execute(
      sql`update wf.runs set status = 'running', lease_owner = 'gone', wake_at = null,
          lease_until = clock_timestamp() - interval '1 second' where id = ${runId}`,
    );

    expect(await shop.catchUpOnce()).toBe(0);
    expect(await billing.catchUpOnce()).toBe(1);
  });

  it("start a run in one app from an emission of the other, which that app wakes", async () => {
    const { shop } = await apps({
      shop: { worker: false, catchUp: false, dispatcher: true },
      billing: { worker: true, catchUp: true, dispatcher: false },
    });

    const occurrence = await shop.emit("order.paid", { orderId: 1 });
    await t.waitForDispatch(occurrence);
    const [run] = await t.allRuns();

    expect((await t.waitForRun(run?.id ?? "", "completed")).output).toBe("written");
    // The dispatcher of the shop did not send it to its own queue, where no code waits for it.
    expect(await waiting("wf-wake-shop")).toBe(0);
  });

  it("release a wait in one app with an emission of the other", async () => {
    const { shop, billing } = await apps({
      shop: { worker: false, catchUp: false, dispatcher: true },
      billing: { worker: true, catchUp: true, dispatcher: false },
    });
    const runId = await billing.trigger(awaitPayment.slug, {});
    await t.waitForRun(runId, "waiting");

    await shop.emit("order.paid", { orderId: 2 });

    expect((await t.waitForRun(runId, "completed")).output).toEqual({ orderId: 2 });
    expect(await waiting("wf-wake-shop")).toBe(0);
  });

  it("wake at once the runs of the app whose dispatcher handles the emission", async () => {
    // No catch-up anywhere: only the dispatcher can wake the run.
    const { billing } = await apps({
      billing: { worker: true, catchUp: false, dispatcher: true },
    });

    const occurrence = await billing.emit("order.paid", { orderId: 3 });
    await t.waitForDispatch(occurrence);
    const [run] = await t.allRuns();

    expect((await t.waitForRun(run?.id ?? "", "completed")).output).toBe("written");
  });

  it("wake at once a wait of the app whose dispatcher handles the emission", async () => {
    // No catch-up anywhere: only the dispatcher can wake the run.
    const { billing } = await apps({
      billing: { worker: true, catchUp: false, dispatcher: true },
    });
    const runId = await billing.trigger(awaitPayment.slug, {});
    await t.waitForRun(runId, "waiting");

    await billing.emit("order.paid", { orderId: 4 });

    expect((await t.waitForRun(runId, "completed")).output).toEqual({ orderId: 4 });
  });

  it("refuse a workflow started by an event its app does not declare, even one another app synced", async () => {
    await apps();

    await expect(t.engine({ app: "late", workflows: [invoice], roles: false })).rejects.toThrow(
      "Unknown event: order.paid",
    );
  });
});
