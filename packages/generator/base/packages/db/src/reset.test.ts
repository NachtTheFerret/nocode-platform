import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDb } from "./client";
import { dbEnv } from "./env";
import { resetDatabase } from "./reset";
import type { SeedDb } from "./seed";

const db = createDb(dbEnv().DATABASE_URL);
// A table of the project, as the migrations make them: by the read-write role, in public.
const name = `reset_probe_${process.pid}`;
const table = sql.identifier(name);
// piece:engine
const event = `reset-probe.${process.pid}`;
// end piece:engine

/** Undoes the test: the other tests share the database, and must find their rows. */
class Rollback extends Error {}

const count = async (tx: SeedDb, query: SQL) => {
  const { rows } = await tx.execute<{ count: number }>(query);
  return Number(rows[0]?.count);
};

beforeAll(async () => {
  await db.execute(sql`create table ${table} (content text not null)`);
});

afterAll(async () => {
  await db.execute(sql`drop table if exists ${table}`);
  await db.$client.end();
});

describe("« Réinitialiser la base » of the test mode", () => {
  it("empties the tables of the project and the emissions, and keeps what the code declares", async () => {
    const reset = db.transaction(async (tx) => {
      await tx.execute(sql`insert into ${table} (content) values ('an order')`);
      // piece:engine
      await tx.execute(
        sql`insert into wf.events (name, source, payload_schema) values (${event}, 'custom', '{}'::jsonb)`,
      );
      await tx.execute(
        sql`insert into wf.event_occurrences (event_id, payload) select id, '{}'::jsonb from wf.events where name = ${event}`,
      );
      // end piece:engine

      await resetDatabase(tx);

      expect(await count(tx, sql`select count(*) from ${table}`)).toBe(0);
      // piece:engine
      expect(await count(tx, sql`select count(*) from wf.event_occurrences`)).toBe(0);
      expect(await count(tx, sql`select count(*) from wf.runs`)).toBe(0);
      // What the code declares stays: the engine of each app synced it at its start.
      expect(await count(tx, sql`select count(*) from wf.events where name = ${event}`)).toBe(1);
      // end piece:engine
      throw new Rollback();
    });
    await expect(reset).rejects.toBeInstanceOf(Rollback);
  });
});
