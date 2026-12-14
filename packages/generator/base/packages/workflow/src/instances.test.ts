import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { beatInstance, createInstanceBeat, readInstances } from "./instances";
import { useHarness, waitUntil } from "./testing/harness";

const t = useHarness();

const ID = "0190a3c0-0000-7000-8000-000000000001";
const OTHER = "0190a3c0-0000-7000-8000-000000000002";
const description = { workflows: [{ slug: "ship", versions: [{ version: 2 }] }] };

/** Moves when a process was last seen, by the clock of Postgres. */
async function seenAgo(id: string, seconds: number) {
  await t.db.execute(
    sql`update wf.instances set seen_at = clock_timestamp() - make_interval(secs => ${seconds}) where id = ${id}`,
  );
}

describe("the processes of the apps, in wf.instances", () => {
  it("writes a process at its first sign of life, then only when it was seen and what it runs", async () => {
    await beatInstance(t.db, { id: ID, app: "api", commit: "4e1f0c2", description });
    const [first] = await readInstances(t.db);
    expect(first).toMatchObject({
      id: ID,
      app: "api",
      commit: "4e1f0c2",
      description,
      running: true,
    });

    await seenAgo(ID, 5);
    const later = { workflows: [] };
    await beatInstance(t.db, { id: ID, app: "api", commit: "9b8d7e6", description: later });
    const [again] = await readInstances(t.db);
    expect(again).toMatchObject({ commit: "9b8d7e6", description: later });
    expect(again?.startedAt).toEqual(first?.startedAt);
    expect(again!.seenAt.getTime()).toBeGreaterThan(first!.seenAt.getTime() - 1000);
  });

  it("says a process seen more than 30 s ago no longer runs, and forgets one not seen for a day", async () => {
    await beatInstance(t.db, { id: ID, app: "api", commit: null, description });
    await beatInstance(t.db, { id: OTHER, app: "worker", commit: null, description });
    await seenAgo(ID, 31);
    expect((await readInstances(t.db)).map(({ app, running }) => [app, running])).toEqual([
      ["api", false],
      ["worker", true],
    ]);

    await seenAgo(ID, 24 * 3600 + 1);
    // Any process forgets it, at its own sign of life.
    await beatInstance(t.db, { id: OTHER, app: "worker", commit: null, description });
    expect((await readInstances(t.db)).map(({ app }) => app)).toEqual(["worker"]);
  });

  it("beats while started, and deletes its row when it stops", async () => {
    const logger = { warn: vi.fn() };
    const beat = createInstanceBeat({
      db: t.db,
      instance: { id: ID, app: "api", commit: null, description },
      logger,
      everyMs: 50,
    });
    beat.start();
    await waitUntil("its first sign of life", async () => (await readInstances(t.db)).length === 1);
    await seenAgo(ID, 20);
    await waitUntil(
      "a sign of life after",
      async () => (await readInstances(t.db))[0]!.seenAt > new Date(Date.now() - 10_000),
    );

    await beat.stop();
    expect(await readInstances(t.db)).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
