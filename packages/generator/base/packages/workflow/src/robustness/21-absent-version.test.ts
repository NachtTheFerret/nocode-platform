import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createAdmin } from "../admin";
import { beatInstance } from "../instances";
import { defineEvent, defineWorkflow } from "../registry";
import { useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

const version = (number: number) =>
  defineWorkflow({
    slug: "rolled",
    version: number,
    trigger: { type: "cron" },
    input: z.unknown(),
    run: async () => number,
  });

/** A process of the app that says it is alive, with the versions of `rolled` its code keeps. */
async function processWith(id: number, versions: number[]) {
  await beatInstance(t.db, {
    id: `0190a3c0-0000-7000-8000-00000000000${id}`,
    app: "api",
    commit: null,
    description: {
      workflows: [{ slug: "rolled", versions: versions.map((number) => ({ version: number })) }],
    },
  });
}

/** A connection to Valkey that is up: the catch-up sends its wake-ups through it. */
async function connected() {
  const connection = t.redis.duplicate();
  await waitUntil("Valkey", async () => connection.status === "ready");
  return connection;
}

/** A run of version 1, then an engine whose code no longer has it, as after a deploy. */
async function runOfAbsentVersion() {
  const former = await t.engine({
    workflows: [version(1)],
    connection: await connected(),
    roles: false,
  });
  const runId = await former.trigger("rolled", {});
  const current = await t.engine({ workflows: [version(2)], roles: false });
  return { former, current, runId };
}

describe("the state of each version, as the processes alive keep it", () => {
  /** The state of each version of `rolled`, by number. */
  async function states() {
    const { rows } = await t.db.execute<{ version: number; status: string }>(
      sql`select version, status from wf.workflow_versions order by version`,
    );
    return Object.fromEntries(rows.map((row) => [row.version, row.status]));
  }

  it("is draining while a process keeps an older version, retired once none does, draining again when it comes back", async () => {
    await t.engine({ workflows: [version(2), version(1)], roles: false });
    await processWith(1, [1, 2]);
    expect(await states()).toEqual({ 1: "draining", 2: "active" });

    // The process now runs code without version 1.
    await processWith(1, [2]);
    expect(await states()).toEqual({ 1: "retired", 2: "active" });

    // Another process with it starts.
    await processWith(2, [1, 2]);
    expect(await states()).toEqual({ 1: "draining", 2: "active" });
  });

  it("counts the runs not finished of each version, which retiring it waits for", async () => {
    const { current, runId } = await runOfAbsentVersion();
    await current.trigger("rolled", {});
    await processWith(1, [1, 2]);
    await t.db.execute(sql`update wf.runs set status = 'completed' where id <> ${runId}`);
    await current.trigger("rolled", {});

    for (const counts of ["all", "active"] as const) {
      const workflows = await createAdmin(t.db, { app: { id: "api" } }).workflows({ counts });
      expect(
        workflows
          .find((workflow) => workflow.slug === "rolled")
          ?.versions.map(({ version: number, status, unfinished }) => [number, status, unfinished]),
      ).toEqual([
        [1, "draining", 1],
        [2, "active", 1],
      ]);
    }
  });
});

describe("a run whose version is in the code of no process", () => {
  it("is blocked, then starts again by itself when a process with its version is alive", async () => {
    const { former, current, runId } = await runOfAbsentVersion();
    await processWith(1, [2]);

    expect(await current.execute(runId)).toBe("not-claimed");
    expect(await t.runOf(runId)).toMatchObject({ status: "blocked", version: 1 });
    // Blocked, it is no longer due: the catch-up leaves it.
    expect(await former.catchUpOnce()).toBe(0);
    // The admin API counts it among the runs not finished.
    const workflows = await createAdmin(t.db, { app: { id: "api" } }).workflows({
      counts: "active",
    });
    expect(workflows.find((workflow) => workflow.slug === "rolled")?.runs).toEqual({ blocked: 1 });

    // The code comes back: a process that keeps version 1 says it is alive.
    await processWith(2, [1, 2]);
    expect(await t.runOf(runId)).toMatchObject({ status: "pending" });
    expect(await former.catchUpOnce()).toBe(1);
    expect(await former.execute(runId)).toBe("completed");
    expect(await t.runOf(runId)).toMatchObject({ status: "completed", output: 1 });
  });

  /** Ages what makes a run due, or its lease expired: the catch-up gives a process time to start. */
  async function dueFor(runId: string, seconds: number) {
    await t.db.execute(sql`
      update wf.runs set
        wake_at = clock_timestamp() - make_interval(secs => ${seconds}),
        lease_until = case when status = 'running'
          then clock_timestamp() - make_interval(secs => ${seconds}) end
      where id = ${runId}
    `);
  }

  it.each(["pending", "sleeping", "waiting", "running"] as const)(
    "is blocked by the catch-up alone, %s: no wake-up is ever sent for it",
    async (status) => {
      const { former, runId } = await runOfAbsentVersion();
      await t.db.execute(
        sql`update wf.runs set status = ${status}, lease_owner = 'gone' where id = ${runId}`,
      );
      await dueFor(runId, 31);
      await processWith(1, [2]);
      const current = await t.engine({
        workflows: [version(2)],
        connection: await connected(),
        roles: false,
      });

      expect(await current.catchUpOnce()).toBe(0);
      expect(await t.runOf(runId)).toMatchObject({
        status: "blocked",
        leaseOwner: null,
        leaseUntil: null,
      });

      // The code comes back, and the run goes on by itself.
      await processWith(2, [1, 2]);
      expect(await former.catchUpOnce()).toBe(1);
      expect(await former.execute(runId)).toBe("completed");
    },
  );

  it("is blocked once the event it waits for comes, and goes on with it when its code is back", async () => {
    const returned = defineEvent("tool.returned", z.object({ id: z.number() }));
    const waiting = (number: number) =>
      defineWorkflow({
        slug: "rolled",
        version: number,
        trigger: { type: "cron" },
        input: z.unknown(),
        run: (ctx) => ctx.waitFor("returned", "tool.returned", { timeout: "7d" }),
      });
    const former = await t.engine({
      workflows: [waiting(1)],
      events: [returned],
      connection: await connected(),
      roles: false,
    });
    const runId = await former.trigger("rolled", {});
    expect(await former.execute(runId)).toBe("suspended");
    const current = await t.engine({
      workflows: [waiting(2)],
      events: [returned],
      connection: await connected(),
      roles: false,
    });
    await processWith(1, [2]);

    // Nothing is due yet: its version may come back before it matters.
    await current.catchUpOnce();
    expect(await t.runOf(runId)).toMatchObject({ status: "waiting" });

    await current.emit("tool.returned", { id: 7 });
    await current.dispatchOnce();
    await dueFor(runId, 31);
    await current.catchUpOnce();
    expect(await t.runOf(runId)).toMatchObject({ status: "blocked" });

    await processWith(2, [1, 2]);
    expect(await former.execute(runId)).toBe("completed");
    expect(await t.runOf(runId)).toMatchObject({ output: { id: 7 } });
  });

  it("is left due by the catch-up for 30 s, the time for its app to start again", async () => {
    const { former, runId } = await runOfAbsentVersion();
    await processWith(1, [2]);
    const current = await t.engine({
      workflows: [version(2)],
      connection: await connected(),
      roles: false,
    });
    await dueFor(runId, 25);

    await current.catchUpOnce();
    expect(await t.runOf(runId)).toMatchObject({ status: "pending" });

    // An engine with its code never blocks it, even before it has written itself.
    await dueFor(runId, 60);
    expect(await former.catchUpOnce()).toBe(1);
    expect(await t.runOf(runId)).toMatchObject({ status: "pending" });
  });

  it("is left due by the catch-up when a process alive keeps its version, or when none writes itself", async () => {
    const { runId } = await runOfAbsentVersion();
    const current = await t.engine({
      workflows: [version(2)],
      connection: await connected(),
      roles: false,
    });
    await dueFor(runId, 60);

    await current.catchUpOnce();
    expect(await t.runOf(runId)).toMatchObject({ status: "pending" });

    await processWith(1, [2]);
    await processWith(2, [1]);
    await current.catchUpOnce();
    expect(await t.runOf(runId)).toMatchObject({ status: "pending" });
  });

  it("stays due when a running process keeps its version: that one will run it", async () => {
    const { current, runId } = await runOfAbsentVersion();
    await processWith(1, [2]);
    await processWith(2, [1]);

    expect(await current.execute(runId)).toBe("not-claimed");
    expect(await t.runOf(runId)).toMatchObject({ status: "pending" });
  });

  it("stays due when no process writes itself: nothing says the version is absent", async () => {
    const { current, runId } = await runOfAbsentVersion();

    expect(await current.execute(runId)).toBe("not-claimed");
    expect(await t.runOf(runId)).toMatchObject({ status: "pending" });
  });

  it("is blocked when the only process with its version was seen more than 30 s ago", async () => {
    const { current, runId } = await runOfAbsentVersion();
    await processWith(1, [2]);
    await processWith(2, [1]);
    await t.db.execute(
      sql`update wf.instances set seen_at = clock_timestamp() - interval '31 seconds'
          where id = '0190a3c0-0000-7000-8000-000000000002'`,
    );

    expect(await current.execute(runId)).toBe("not-claimed");
    expect(await t.runOf(runId)).toMatchObject({ status: "blocked" });
  });

  it("can be cancelled while blocked", async () => {
    const { current, runId } = await runOfAbsentVersion();
    await processWith(1, [2]);
    await current.execute(runId);

    await current.actions.cancel(runId);
    expect(await t.runOf(runId)).toMatchObject({ status: "cancelled" });
    // Cancelled, the code that comes back leaves it so.
    await processWith(2, [1]);
    expect(await t.runOf(runId)).toMatchObject({ status: "cancelled" });
  });
});
