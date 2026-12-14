import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDb } from "./client";
import { dbEnv } from "./env";
import { applyMigrations, migrateExclusively } from "./migrate";

// Schemas of their own, the migrations included: the real ones are not touched.
const schema = `migrate_probe_${process.pid}`;
const folder = mkdtempSync(join(tmpdir(), "migrations-"));
const config = { migrationsFolder: folder, migrationsSchema: schema, migrationsTable: "applied" };

/** Two apps that start together: two pools, as two processes have. */
const first = createDb(dbEnv().DATABASE_URL);
const second = createDb(dbEnv().DATABASE_URL);

beforeAll(() => {
  const migration = join(folder, "20260101000000_probe");
  mkdirSync(migration);
  // Slow: both apps would read the list of the applied migrations before either one commits.
  writeFileSync(
    join(migration, "migration.sql"),
    `select pg_sleep(0.5);--> statement-breakpoint\ncreate table "${schema}"."probe" (id int);`,
  );
});

afterAll(async () => {
  await first.execute(sql`drop schema if exists ${sql.identifier(schema)} cascade`);
  await Promise.all([first.$client.end(), second.$client.end()]);
  rmSync(folder, { recursive: true, force: true });
});

describe("migrateExclusively", () => {
  it("applies the migrations once when two apps start together", async () => {
    const results = await Promise.allSettled([
      migrateExclusively(first, config),
      migrateExclusively(second, config),
    ]);

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    const { rows } = await first.execute<{ count: number }>(
      sql`select count(*)::int as count from ${sql.identifier(schema)}.applied`,
    );
    expect(rows[0]?.count).toBe(1);
  });

  it("gives the lock back, for the next start", async () => {
    await migrateExclusively(second, config);

    // The session that held it ends just after the call returns, and the lock goes with it.
    // The key of a lock on one bigint, split as pg_locks shows it.
    await expect
      .poll(async () => {
        const { rows } = await first.execute<{ held: number }>(
          sql`select count(*)::int as held from pg_locks
              where locktype = 'advisory' and classid = 0 and objid = 4729003 and objsubid = 1`,
        );
        return rows[0]?.held;
      })
      .toBe(0);
  });
});

describe("applyMigrations", () => {
  // Its own schemas and folder, as above: the real migrations are not touched.
  const reported = `migrate_report_${process.pid}`;
  const pending = mkdtempSync(join(tmpdir(), "migrations-"));
  const options = {
    migrationsFolder: pending,
    migrationsSchema: reported,
    migrationsTable: "applied",
  };
  const add = (name: string, statements: string[]) => {
    mkdirSync(join(pending, name));
    writeFileSync(
      join(pending, name, "migration.sql"),
      statements.join("--> statement-breakpoint\n"),
    );
  };

  afterAll(async () => {
    await first.execute(sql`drop schema if exists ${sql.identifier(reported)} cascade`);
    rmSync(pending, { recursive: true, force: true });
  });

  it("says the migrations it applied, then that there is none left", async () => {
    add("20260101000000_sites", [
      `create table "${reported}"."sites" (id int primary key, name text);`,
      `insert into "${reported}"."sites" values (1, 'Le potager');`,
    ]);
    add("20260102000000_size", [`alter table "${reported}"."sites" add column size int;`]);

    expect(await applyMigrations(first, options)).toEqual({
      ok: true,
      lines: ["Applied 2 migrations:", "  20260101000000_sites", "  20260102000000_size"],
    });
    expect(await applyMigrations(first, options)).toEqual({
      ok: true,
      lines: ["No migration to apply: 2 already applied"],
    });
  });

  it("names the migration that fails, what Postgres said and its statement, and applies none (test of 2026-12-14, J33)", async () => {
    // A column NOT NULL without a default, on a table that has a row: the case of the test.
    add("20260103000000_owner", [`alter table "${reported}"."sites" add column owner text;`]);
    add("20260104000000_reference", [
      `alter table "${reported}"."sites" add column reference text not null;`,
    ]);

    expect(await applyMigrations(first, options)).toEqual({
      ok: false,
      lines: [
        'Migration 20260104000000_reference failed: column "reference" of relation "sites" contains null values',
        `Statement: alter table "${reported}"."sites" add column reference text not null;`,
        "None of the migrations to apply was applied: they run in one transaction.",
      ],
    });
    // The one before it went with it: the database is as the version running knows it.
    const { rows } = await first.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns
          where table_schema = ${reported} and table_name = 'sites' order by ordinal_position`,
    );
    expect(rows.map((row) => row.column_name)).toEqual(["id", "name", "size"]);
  });

  it("says why when Postgres cannot be reached", async () => {
    const nowhere = createDb("postgres://probe:probe@127.0.0.1:1/probe");
    try {
      expect(await applyMigrations(nowhere, options)).toEqual({
        ok: false,
        lines: [expect.stringMatching(/^The migrations cannot be applied: .*ECONNREFUSED/)],
      });
    } finally {
      await nowhere.$client.end();
    }
  });
});
