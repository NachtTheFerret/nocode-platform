import { setTimeout as delay } from "node:timers/promises";

import { Client } from "pg";
import type { TestProject } from "vitest/node";

/** Any number, as long as it stays the same: it names the lock of the tests of the engine. */
const TESTS_LOCK = 7_203_114;

/** How often the clock of the tests moves on: short beside their leases and their delays. */
const TICK_MS = 10;

/** The time in microseconds, from a counter that nobody sets right: it has no jump. */
const steadyMicroseconds = () => Math.round((performance.timeOrigin + performance.now()) * 1000);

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
  // The clock of the tests (`TEST_CLOCK`): the last tick of this process, or one microsecond after
  // the latest reading. Sequences, as every connection must see a tick or a reading at once,
  // whatever its transaction. `clock` holds what `turnClockBack` takes off.
  await client.query("create sequence if not exists wf_robustness.tick");
  await client.query("create sequence if not exists wf_robustness.latest_reading");
  await client.query("create table if not exists wf_robustness.clock (behind interval not null)");
  await client.query(`
    create or replace function wf_robustness.clock_timestamp() returns timestamptz
    language sql volatile
    as $$
      select timestamptz 'epoch'
        + setval('wf_robustness.latest_reading', greatest(
            (select last_value from wf_robustness.tick),
            (select last_value + 1 from wf_robustness.latest_reading)
          )) * interval '1 microsecond'
        - coalesce((select sum(behind) from wf_robustness.clock), interval '0')
    $$
  `);
  await client.query(`
    create or replace function wf_robustness.statement_timestamp() returns timestamptz
    language sql stable
    as $$
      select timestamptz 'epoch'
        + (select last_value from wf_robustness.tick) * interval '1 microsecond'
        - coalesce((select sum(behind) from wf_robustness.clock), interval '0')
    $$
  `);
  // The start of the transaction: how long ago it was, only Postgres knows.
  await client.query(`
    create or replace function wf_robustness.now() returns timestamptz
    language sql stable
    as $$
      select wf_robustness.statement_timestamp()
        - (pg_catalog.clock_timestamp() - pg_catalog.now())
    $$
  `);
  await client.query("select setval('wf_robustness.latest_reading', $1)", [steadyMicroseconds()]);

  const tick = () =>
    client.query("select setval('wf_robustness.tick', $1)", [steadyMicroseconds()]);
  await tick();
  let over = false;
  const ticking = (async () => {
    while (!over) {
      await delay(TICK_MS);
      await tick();
    }
  })();
  return async () => {
    over = true;
    await ticking;
    await client.end();
  };
}
