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
      revision: 7,
      features: [
        "meta",
        "workflows.counts",
        "runs.detail",
        "engine",
        "meta.app",
        "app",
        "workflows.lastFailedAt",
        "engine.overdue.workflows",
        "runs.filters",
        "runs.facets",
        "meta.branch",
        "test",
        "tables",
        "tables.values",
      ],
      limits: { runs: 100, steps: MAX_STEPS },
      now: expect.any(Date),
      app: { id: "shipping" },
      branch: null,
      test: false,
      startedAt: expect.any(Date),
    });
    expect([ADMIN_REVISION, ADMIN_FEATURES.length]).toEqual([7, 14]);
    // The test mode an app opens in development.
    expect((await adminOf(t.db, { app: { id: "shipping" }, test: true }).meta()).test).toBe(true);
    // The branch the app gives, as its start read it.
    expect(
      (await adminOf(t.db, { app: { id: "shipping" }, branch: "feature/notify" }).meta()).branch,
    ).toBe("feature/notify");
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

  /** Three runs a minute apart and more: one of ship running, one of other done, one failed. */
  async function threeRuns() {
    const wf = await engine();
    const running = await wf.trigger(ship.slug, { order: 1 });
    const done = await wf.trigger(other.slug, { customer: "Zoé Martin" });
    const failed = await wf.trigger(other.slug, { customer: "Ali 100%" });
    await setRun(running, sql`status = 'running', created_at = now() - interval '2 hours'`);
    await setRun(
      done,
      sql`status = 'completed', created_at = now() - interval '30 minutes', finished_at = now() - interval '30 minutes' + interval '5 seconds'`,
    );
    await setRun(
      failed,
      sql`status = 'failed', created_at = now() - interval '10 minutes', finished_at = now() - interval '10 minutes' + interval '200 milliseconds', error = '{"name":"Error","message":"The carrier answered 500"}'::jsonb`,
    );
    const admin = createAdmin(t.db);
    const ids = async (filter: Omit<Parameters<typeof admin.runs>[0], "limit">) =>
      (await admin.runs({ limit: 10, ...filter })).runs.map((run) => run.id);
    return { wf, admin, ids, running, done, failed };
  }

  it("filters the runs by several workflows and statuses, a version, a period and a duration", async () => {
    const { ids, running, done, failed } = await threeRuns();
    const hourAgo = new Date(Date.now() - 60 * 60_000);

    expect(await ids({ workflow: [ship.slug, other.slug] })).toEqual([failed, done, running]);
    expect(await ids({ status: ["running", "failed"] })).toEqual([failed, running]);
    expect(await ids({ version: 1 })).toEqual([failed, done, running]);
    expect(await ids({ version: 2 })).toEqual([]);
    expect(await ids({ from: hourAgo })).toEqual([failed, done]);
    expect(await ids({ to: hourAgo })).toEqual([running]);
    // From its start to its end, or to now: the running one has lasted two hours.
    expect(await ids({ minDuration: 1000, maxDuration: 10_000 })).toEqual([done]);
    expect(await ids({ minDuration: 60 * 60_000 })).toEqual([running]);
  });

  it("finds the words of an error and of an input, whatever their case, a % as itself", async () => {
    const { ids, done, failed } = await threeRuns();

    expect(await ids({ error: "CARRIER answered" })).toEqual([failed]);
    expect(await ids({ input: "zoé" })).toEqual([done]);
    expect(await ids({ input: "100%" })).toEqual([failed]);
    expect(await ids({ input: "1_0" })).toEqual([]);
  });

  it("keeps the runs that have a step of a key", async () => {
    const wf = await engine();
    const labelled = await wf.trigger(ship.slug, {});
    await wf.execute(labelled);
    await wf.trigger(ship.slug, {});
    const admin = createAdmin(t.db);

    expect((await admin.runs({ step: "label", limit: 10 })).runs.map((run) => run.id)).toEqual([
      labelled,
    ]);
    expect((await admin.runs({ step: "nothing", limit: 10 })).runs).toEqual([]);
  });

  it("sorts by duration or by start, either way, and pages on by what it sorts by", async () => {
    const { admin, running, done, failed } = await threeRuns();
    const page = (sort: "createdAt" | "duration", order: "asc" | "desc", after?: string) =>
      admin.runs({ sort, order, limit: 2, after });

    const longest = await page("duration", "desc");
    const rest = await page("duration", "desc", longest.next ?? undefined);
    const shortest = await page("duration", "asc");
    const longer = await page("duration", "asc", shortest.next ?? undefined);
    const oldest = await page("createdAt", "asc");
    const later = await page("createdAt", "asc", oldest.next ?? undefined);

    expect(longest.runs.map((run) => run.id)).toEqual([running, done]);
    expect(rest.runs.map((run) => run.id)).toEqual([failed]);
    expect(rest.next).toBeNull();
    // 200 milliseconds, 5 seconds, then the running one, two hours so far.
    expect(shortest.runs.map((run) => run.id)).toEqual([failed, done]);
    expect(shortest.next).toBe(done);
    expect(longer.runs.map((run) => run.id)).toEqual([running]);
    expect(longer.next).toBeNull();
    expect(oldest.runs.map((run) => run.id)).toEqual([running, done]);
    expect(later.runs.map((run) => run.id)).toEqual([failed]);
  });

  it("counts the runs of a filter by status, workflow and version, each without its own condition", async () => {
    const { admin } = await threeRuns();

    expect(await admin.facets({ status: ["failed"] })).toEqual({
      status: { running: 1, completed: 1, failed: 1 },
      workflow: { other: 1 },
      version: { "1": 1 },
    });
    expect(await admin.facets({ workflow: other.slug })).toEqual({
      status: { completed: 1, failed: 1 },
      workflow: { ship: 1, other: 2 },
      version: { "1": 2 },
    });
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
    const ids: string[] = [];
    for (const [index, workflow] of many.entries()) {
      for (let run = 0; run <= index % 3; run += 1) {
        const id = await wf.trigger(workflow.slug, {});
        ids.push(id);
        // The later the workflow, the longer overdue: the list comes out in reverse.
        await setRun(id, sql`wake_at = now() - make_interval(mins => ${index + 1}::int)`);
      }
    }

    const { overdue } = await createAdmin(t.db).engine();

    expect(overdue.workflows.map((workflow) => workflow.slug)).toEqual(
      many.map((workflow) => workflow.slug).toReversed(),
    );
    // One run, two or three by the rank of the workflow: 19 + 2 × 18 + 3 × 18.
    expect(overdue.runs).toBe(109);
    expect(overdue.workflows.reduce((sum, workflow) => sum + workflow.runs, 0)).toBe(overdue.runs);
    expect(overdue.workflows.at(-1)).toMatchObject({ slug: "late-00", runs: 1 });
    // The run created last, the one of the workflow overdue the longest.
    expect(overdue.oldest).toEqual((await t.runOf(ids.at(-1) ?? "")).wakeAt);
    expect(overdue.workflows[0]?.oldest).toEqual(overdue.oldest);
  });

  it("tells an emission from a step, whether the workflow or one of its steps emitted it", async () => {
    const emitting = testWorkflow("emitting", async (ctx) => {
      await ctx.emit(paid.name, { orderId: 1 });
      await ctx.step("notify", async () => {
        await ctx.emit(paid.name, { orderId: 2 });
        return "sent";
      });
      return "done";
    });
    const wf = await t.engine({ workflows: [emitting], events: [paid], roles: false });
    const id = await wf.trigger(emitting.slug, {});
    await wf.execute(id);
    const admin = createAdmin(t.db);

    const steps = (await admin.run(id))?.steps ?? [];

    expect(Object.fromEntries(steps.map((step) => [step.key, [step.kind, step.role]]))).toEqual({
      "emit:order.paid#0": ["step", "emit"],
      notify: ["step", "step"],
      "notify.emit:order.paid#0": ["step", "emit"],
    });
    expect((await admin.step(id, "emit:order.paid#0"))?.role).toBe("emit");
    expect((await admin.step(id, "notify.emit:order.paid#0"))?.role).toBe("emit");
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
