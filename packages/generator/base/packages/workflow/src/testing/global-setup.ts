import { Client } from "pg";
import type { TestProject } from "vitest/node";

/** Any number, as long as it stays the same: it names the lock of the tests of the engine. */
const TESTS_LOCK = 7_203_114;

/**
 * Two launches at once would empty each other's tables. The lock goes with the connection, so a
 * launch that is killed does not keep it.
 */
export default async function setup(project: TestProject) {
  const connectionString = project.config.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set: run pnpm bootstrap");
  }
  const client = new Client({ connectionString });
  await client.connect();
  await client.query("select pg_advisory_lock($1)", [TESTS_LOCK]);
  await client.query("create schema if not exists wf_robustness");
  await client.query(`
    create table if not exists wf_robustness.effects (
      id bigint generated always as identity primary key,
      name text not null,
      idempotency_key text
    )
  `);
  // The clock of Postgres, for the tests that turn it back (`useHarness({ clockGoesBack: true })`).
  // Inside, `pg_catalog.` names the real one: unqualified, the function would call itself.
  await client.query("create table if not exists wf_robustness.clock (behind interval not null)");
  await client.query(`
    create or replace function wf_robustness.clock_timestamp() returns timestamptz
    language sql volatile
    as $$
      select pg_catalog.clock_timestamp()
        - coalesce((select sum(behind) from wf_robustness.clock), interval '0')
    $$
  `);
  return async () => {
    await client.end();
  };
}
