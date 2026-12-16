import pg from "pg";
import { describe, expect, it } from "vitest";

import { DevBackends, DevUnavailable } from "#src/dev-backends";
import { type Migration, replayMigrations } from "#src/migration-replay";

// The migrations a merge would leave, replayed on an empty database (ADR 0029, K29), in the
// Postgres of docker/compose.yaml.

const DATABASE_URL = process.env.DEV_DATABASE_URL;

function backends() {
  if (!DATABASE_URL) {
    throw new Error(
      "These tests need DEV_DATABASE_URL: run pnpm bootstrap, which names it in apps/executor/.env",
    );
  }
  return new DevBackends(DATABASE_URL, undefined);
}

const migration = (name: string, ...statements: string[]): Migration => ({
  path: `packages/db/migrations/${name}/migration.sql`,
  sql: statements.join("\n--> statement-breakpoint\n"),
});

const start = migration(
  "20261201080000_init",
  'CREATE TABLE "customers" ("id" integer PRIMARY KEY, "name" text);',
);

async function admin<T>(work: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** The temporary databases and roles there, whoever made them. */
const scratch = () =>
  admin(async (client) => {
    const { rows } = await client.query<{ name: string }>(
      "SELECT datname AS name FROM pg_database WHERE datname ~ '^m_[0-9a-f]{24}$' UNION SELECT rolname FROM pg_roles WHERE rolname ~ '^m_[0-9a-f]{24}$' ORDER BY 1",
    );
    return rows.map((row) => row.name);
  });

describe("the replay of migrations (K29)", { timeout: 30_000 }, () => {
  it("passes when the new migrations apply after those of the target", async () => {
    const note = migration(
      "20261202080000_note",
      'ALTER TABLE "customers" ADD COLUMN "note" text;',
    );
    const phone = migration(
      "20261203080000_phone",
      'ALTER TABLE "customers" ADD COLUMN "phone" text;',
      'CREATE INDEX "customers_phone_index" ON "customers" ("phone");',
    );
    expect(await replayMigrations(backends(), [start, note], [start, note, phone])).toEqual({
      state: "passed",
    });
    expect(await replayMigrations(backends(), [start, note], [start, note])).toEqual({
      state: "none",
    });
    // Into a branch that is absent, so a database that has nothing yet.
    expect(await replayMigrations(backends(), [], [start, note])).toEqual({ state: "passed" });
  });

  it("names the migration that adds a column another branch added too, with what Postgres says", async () => {
    const theirs = migration(
      "20261203080000_theirs",
      'ALTER TABLE "customers" ADD COLUMN "note" text;',
    );
    const ours = migration(
      "20261202080000_ours",
      'ALTER TABLE "customers" ADD COLUMN "note" text;',
    );
    expect(await replayMigrations(backends(), [start, theirs], [start, theirs, ours])).toEqual({
      state: "failed",
      on: "target",
      path: ours.path,
      message: 'column "note" of relation "customers" already exists',
    });
  });

  it("says one that applies to the target but breaks a new database, where the dates order them", async () => {
    // The target indexes a column the source, dated before, drops.
    const index = migration(
      "20261203080000_index",
      'CREATE INDEX "customers_name_index" ON "customers" ("name");',
    );
    const drop = migration("20261202080000_drop", 'ALTER TABLE "customers" DROP COLUMN "name";');
    expect(await replayMigrations(backends(), [start, index], [start, drop, index])).toEqual({
      state: "failed",
      on: "new",
      path: index.path,
      message: 'column "name" does not exist',
    });
  });

  it("applies the new ones in one transaction, as a deploy does", async () => {
    const value = migration("20261201080000_status", `CREATE TYPE "status" AS ENUM ('open');`);
    const add = migration("20261202080000_add", `ALTER TYPE "status" ADD VALUE 'closed';`);
    const use = migration(
      "20261203080000_use",
      `CREATE TABLE "orders" ("status" "status" DEFAULT 'closed');`,
    );
    // Each applied by a deploy of its own, then both by one.
    expect(await replayMigrations(backends(), [value, add], [value, add, use])).toEqual({
      state: "passed",
    });
    expect(await replayMigrations(backends(), [value], [value, add, use])).toMatchObject({
      state: "failed",
      on: "target",
      path: use.path,
      message: expect.stringContaining("unsafe use of new value"),
    });
  });

  it("cannot tell when those of the target do not replay, when one was not read, or runs too long", async () => {
    const broken = migration("20261202080000_broken", 'ALTER TABLE "absent" ADD COLUMN "a" text;');
    const later = migration("20261203080000_later", 'CREATE TABLE "later" ("id" integer);');
    expect(
      await replayMigrations(backends(), [start, broken], [start, broken, later]),
    ).toMatchObject({ state: "unknown", path: broken.path, message: expect.any(String) });

    expect(
      await replayMigrations(backends(), [start], [start, { ...later, sql: null }]),
    ).toMatchObject({ state: "unknown", path: later.path });

    const slow = migration("20261204080000_slow", "SELECT pg_sleep(20);");
    expect(await replayMigrations(backends(), [start], [start, slow], 500)).toMatchObject({
      state: "unknown",
      path: slow.path,
    });
    // Out of the transaction its time is set in.
    const escaped = migration("20261204080000_escaped", "COMMIT;", "SELECT pg_sleep(20);");
    expect(await replayMigrations(backends(), [start], [start, escaped], 500)).toMatchObject({
      state: "unknown",
      path: escaped.path,
    });
  });

  // Two previews of a merge at once removed the same one: the second answered 503 (2026-12-16).
  it("goes on when one left behind cannot be removed, as when several remove it at once", async () => {
    const named = (age: number, end: string) =>
      `m_${(Date.now() - age).toString(16).padStart(12, "0")}${end.repeat(12)}`;
    const kept = named(3 * 3_600_000, "b");
    const old = named(2 * 3_600_000, "c");
    await admin(async (client) => {
      // Postgres does not drop a role that owns something.
      await client.query(`CREATE ROLE ${kept}`);
      await client.query(`GRANT ${kept} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`);
      await client.query(`CREATE SCHEMA ${kept} AUTHORIZATION ${kept}`);
      await client.query(`CREATE ROLE ${old}`);
    });
    try {
      const replays = await Promise.all(
        Array.from({ length: 4 }, () => replayMigrations(backends(), [], [start])),
      );
      expect(replays.map((replay) => replay.state)).toEqual(Array(4).fill("passed"));
      const left = await scratch();
      expect(left).toContain(kept);
      expect(left).not.toContain(old);
    } finally {
      await admin(async (client) => {
        await client.query(`DROP SCHEMA ${kept}`);
        await client.query(`DROP ROLE ${kept}`);
      });
    }
  });

  it("leaves no database or role behind, removes those an executor that stopped left, and reaches no other", async () => {
    const old = `m_${(Date.now() - 2 * 3_600_000).toString(16).padStart(12, "0")}${"a".repeat(12)}`;
    await admin(async (client) => {
      await client.query(`CREATE ROLE ${old} LOGIN`);
      await client.query(`GRANT ${old} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`);
      await client.query(`CREATE DATABASE ${old} OWNER ${old}`);
    });
    const role = migration("20261202080000_role", "CREATE ROLE intruder;");
    expect(await replayMigrations(backends(), [start], [start, role])).toMatchObject({
      state: "failed",
      message: expect.stringContaining("permission denied"),
    });
    const left = await scratch();
    expect(left).not.toContain(old);
    // Nothing of this run: another run beside it may have its own.
    expect(
      left.filter((name) => Number.parseInt(name.slice(2, 14), 16) < Date.now() - 60_000),
    ).toEqual([]);
  });

  it("is refused with no Postgres for Dev, or one that does not answer", async () => {
    await expect(
      replayMigrations(new DevBackends(undefined, undefined), [], [start]),
    ).rejects.toThrow(DevUnavailable);
    await expect(
      replayMigrations(new DevBackends("postgres://a:b@127.0.0.1:1/c", undefined), [], [start]),
    ).rejects.toThrow(DevUnavailable);
  });
});
