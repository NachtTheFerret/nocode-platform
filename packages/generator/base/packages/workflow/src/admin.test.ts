import { randomUUID } from "node:crypto";

import { type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { ADMIN_FEATURES, ADMIN_REVISION, createAdmin as adminOf, MAX_STEPS } from "./admin";
import { wfEventOccurrences } from "./tables";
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

/** The admin API of the app `api`. */
const createAdmin = (db: typeof t.db) => adminOf(db, { app: { id: "api" } });

/** Puts a run in the state a test reads, by the clock of Postgres. */
async function setRun(id: string, columns: SQL) {
  await t.db.execute(sql`update wf.runs set ${columns} where id = ${id}`);
}

describe("the reads of the admin API", () => {
  it("says its revision, what each revision adds, and which app answers", async () => {
    const meta = await adminOf(t.db, { app: { id: "shipping" } }).meta();

    expect(meta).toEqual({
      api: "admin",
      version: 1,
      revision: 2,
      features: [
        "meta",
        "workflows.counts",
        "runs.detail",
        "engine",
        "meta.app",
        "app",
        "workflows.lastFailedAt",
        "engine.overdue.workflows",
      ],
      limits: { runs: 100, steps: MAX_STEPS },
      now: expect.any(Date),
      app: { id: "shipping" },
    });
    expect([ADMIN_REVISION, ADMIN_FEATURES.length]).toEqual([2, 8]);
  });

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

  it("gives the first steps of a long timeline, and says when it leaves some out", async () => {
    const wf = await engine();
    const id = await wf.trigger(other.slug, {});
    const addSteps = (from: number, to: number) =>
      t.db.execute(sql`
        insert into wf.steps (run_id, step_key, kind, status)
        select ${id}, 's' || g, 'step', 'completed' from generate_series(${from}::int, ${to}::int) g
      `);
    const admin = createAdmin(t.db);

    await addSteps(1, MAX_STEPS);
    const whole = await admin.run(id);
    await addSteps(MAX_STEPS + 1, MAX_STEPS + 1);
    const cut = await admin.run(id);

    expect([whole?.steps.length, whole?.truncated]).toEqual([MAX_STEPS, false]);
    expect([cut?.steps.length, cut?.truncated]).toEqual([MAX_STEPS, true]);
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

  it("counts the failures of the last 24 hours by when they failed, not when they started", async () => {
    const wf = await engine();
    const lately = await wf.trigger(other.slug, {});
    const before = await wf.trigger(other.slug, {});
    await wf.trigger(other.slug, {});
    // Woken after a day of sleep, it failed a minute ago.
    await setRun(
      lately,
      sql`status = 'failed', created_at = now() - interval '25 hours', finished_at = now() - interval '1 minute'`,
    );
    await setRun(
      before,
      sql`status = 'failed', created_at = now() - interval '26 hours', finished_at = now() - interval '25 hours'`,
    );

    const workflows = await createAdmin(t.db).workflows({ counts: "active" });

    expect(workflows.find((workflow) => workflow.slug === other.slug)).toMatchObject({
      runs: { pending: 1 },
      recent: { hours: 24, runs: 1, failed: 1 },
    });
  });

  it("says when a run of each workflow last failed, however long ago, and never for none", async () => {
    const wf = await engine();
    const [lately, before, completed] = [
      await wf.trigger(other.slug, {}),
      await wf.trigger(other.slug, {}),
      await wf.trigger(other.slug, {}),
    ];
    await wf.trigger(ship.slug, {});
    await setRun(lately, sql`status = 'failed', finished_at = now() - interval '3 days'`);
    await setRun(before, sql`status = 'failed', finished_at = now() - interval '40 days'`);
    // Finished later than both, but it did not fail.
    await setRun(completed, sql`status = 'completed', finished_at = now()`);

    const workflows = await createAdmin(t.db).workflows({ counts: "active" });

    expect(workflows.find((workflow) => workflow.slug === other.slug)?.lastFailedAt).toEqual(
      (await t.runOf(lately)).finishedAt,
    );
    expect(workflows.find((workflow) => workflow.slug === ship.slug)?.lastFailedAt).toBeNull();
    expect(
      workflows.find((workflow) => workflow.slug === awaitPayment.slug)?.lastFailedAt,
    ).toBeNull();
  });

  it("says how the engine is doing, each count on the rows it stands for", async () => {
    const wf = await engine();
    // A wait an emission answered, then one still open.
    const answered = await wf.trigger(awaitPayment.slug, {});
    await wf.execute(answered);
    await wf.emit(paid.name, { orderId: 1 });
    await wf.dispatchOnce();
    await wf.execute(answered);
    await wf.execute(await wf.trigger(awaitPayment.slug, {}));
    // Recorded as a table trigger does: no dispatcher has handled it.
    await t.insertSilently(paid.name, { orderId: 2 });
    // Asleep, then due a minute ago (overdue), and a second ago (within the catch-up's margin).
    const late = await wf.trigger(ship.slug, {});
    const onTime = await wf.trigger(ship.slug, {});
    await wf.execute(late);
    await wf.execute(onTime);
    await setRun(late, sql`wake_at = now() - interval '1 minute'`);
    await setRun(onTime, sql`wake_at = now() - interval '1 second'`);
    // Held by two workers, one lease of which ran out a minute ago.
    for (const [owner, until] of [
      ["w:1", sql`now() - interval '1 minute'`],
      ["w:2", sql`now() + interval '1 minute'`],
      ["x:1", sql`now() + interval '1 minute'`],
    ] as const) {
      await setRun(
        await wf.trigger(other.slug, {}),
        sql`status = 'running', lease_owner = ${owner}, lease_until = ${until}`,
      );
    }

    const state = await createAdmin(t.db).engine();

    const [silent] = await t.db
      .select({ createdAt: wfEventOccurrences.createdAt })
      .from(wfEventOccurrences)
      .where(sql`${wfEventOccurrences.payload} = ${JSON.stringify({ orderId: 2 })}::jsonb`);
    expect(state).toEqual({
      now: expect.any(Date),
      outbox: { pending: 1, oldest: silent?.createdAt },
      overdue: {
        seconds: 5,
        runs: 1,
        oldest: (await t.runOf(late)).wakeAt,
        workflows: [{ slug: ship.slug, runs: 1, oldest: (await t.runOf(late)).wakeAt }],
      },
      leases: { running: 3, expired: 1 },
      workers: [
        { worker: "w", running: 2 },
        { worker: "x", running: 1 },
      ],
      openWaits: 1,
    });
  });

  it("splits the overdue runs by workflow, every workflow, the oldest first, adding up", async () => {
    // More workflows than the list of the workers keeps: none is left out.
    const many = Array.from({ length: 55 }, (_, index) =>
      testWorkflow(`late-${String(index).padStart(2, "0")}`, async () => 1),
    );
    const wf = await t.engine({ workflows: many, roles: false });
    for (const [index, workflow] of many.entries()) {
      for (let run = 0; run <= index % 3; run += 1) {
        // The later the workflow, the longer overdue: the list comes out in reverse.
        await setRun(
          await wf.trigger(workflow.slug, {}),
          sql`wake_at = now() - make_interval(mins => ${index + 1}::int)`,
        );
      }
    }

    const { overdue } = await createAdmin(t.db).engine();

    expect(overdue.workflows.map((workflow) => workflow.slug)).toEqual(
      many.map((workflow) => workflow.slug).toReversed(),
    );
    expect(overdue.workflows.reduce((sum, workflow) => sum + workflow.runs, 0)).toBe(overdue.runs);
    expect(overdue.workflows.at(-1)).toMatchObject({ slug: "late-00", runs: 1 });
    expect(overdue.workflows[0]?.oldest).toEqual(overdue.oldest);
  });

  it("gives the worker that holds a running run, and a compensation as one", async () => {
    const gate = t.gate();
    const held = testWorkflow("held", async (ctx) => {
      await ctx.step("hold", async () => {
        await gate.hold();
        return 1;
      });
    });
    const refunded = testWorkflow("refunded", async (ctx) => {
      await ctx.step("charge", async () => 1, { undo: async () => undefined });
      await ctx.step("ship", async () => {
        throw new Error("no truck");
      });
    });
    const wf = await t.engine({ workflows: [held, refunded], roles: false });
    const admin = createAdmin(t.db);
    const running = await wf.trigger(held.slug, {});
    const execution = wf.execute(running);
    await gate.reached;

    const holding = await admin.run(running);
    const { workers } = await admin.engine();
    gate.release();
    await execution;
    const failed = await wf.trigger(refunded.slug, {});
    await wf.execute(failed);
    const steps = (await admin.run(failed))?.steps ?? [];

    expect(holding).toMatchObject({ status: "running", leaseUntil: expect.any(Date) });
    // A lease is `<worker>:<claim>`.
    expect(holding?.leaseOwner?.split(":")[0]).toBe(wf.workerId);
    expect(workers).toEqual([{ worker: wf.workerId, running: 1 }]);
    expect(Object.fromEntries(steps.map((step) => [step.key, [step.role, step.status]]))).toEqual({
      charge: ["step", "completed"],
      ship: ["step", "failed"],
      "undo:charge": ["undo", "completed"],
    });
  });
});
