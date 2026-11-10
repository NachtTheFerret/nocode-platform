import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDb } from "./client";
import { dbEnv } from "./env";
import { migrateExclusively } from "./migrate";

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
