import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDb } from "./client";
import { dbEnv } from "./env";

const rw = createDb(dbEnv().DATABASE_URL);
const ro = createDb(dbEnv({ DATABASE_URL: process.env.DATABASE_URL_RO }).DATABASE_URL);
// A table of its own, created as the migrations create theirs: by the read-write role.
const name = `roles_probe_${process.pid}`;
const table = sql.identifier(name);

beforeAll(async () => {
  await rw.execute(sql`create table ${table} (content text not null)`);
});

afterAll(async () => {
  await rw.execute(sql`drop table if exists ${table}`);
  await Promise.all([rw.$client.end(), ro.$client.end()]);
});

describe("database roles", () => {
  it("lets the read-only role read what the read-write role writes", async () => {
    await rw.execute(sql`insert into ${table} (content) values ('hello')`);
    const { rows } = await ro.execute<{ content: string }>(sql`select content from ${table}`);
    expect(rows).toEqual([{ content: "hello" }]);
  });

  it("grants the read-only role SELECT but not INSERT", async () => {
    const { rows } = await ro.execute<{ canSelect: boolean; canInsert: boolean }>(sql`
      select has_table_privilege(${name}, 'SELECT') as "canSelect",
             has_table_privilege(${name}, 'INSERT') as "canInsert"
    `);
    expect(rows[0]).toEqual({ canSelect: true, canInsert: false });
  });

  // feature:auth
  it("keeps the read-only role out of the accounts: no password hash, session or token", async () => {
    await expect(ro.execute(sql`select count(*) from auth.users`)).rejects.toThrow();
    const { rows } = await ro.execute<{ usage: boolean }>(
      sql`select has_schema_privilege('auth', 'USAGE') as usage`,
    );
    expect(rows[0]).toEqual({ usage: false });
  });
  // end feature:auth
});
