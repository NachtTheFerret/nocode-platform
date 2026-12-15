import { bigint, pgSchema, text } from "drizzle-orm/pg-core";
import { z } from "zod";

import type { WorkflowContext, WorkflowDb } from "../context";
import {
  defineEvent,
  defineWorkflow,
  type EventDefinition,
  type WorkflowTrigger,
} from "../registry";

/**
 * This file is loaded by the tests and by the workers in child processes: nothing of Vitest here.
 */

/**
 * Short enough for the tests, long enough for a busy machine: a heartbeat may come late by most of
 * the lease. With 300 ms, a pause of the CI was enough to lose the lease of a test about something
 * else.
 */
export const TIMINGS = {
  leaseMs: 1000,
  heartbeatMs: 100,
  catchUpIntervalMs: 50,
  sweepIntervalMs: 100,
};

/**
 * The options of a connection of the tests, for a steady clock that only a test turns back
 * (`turnClockBack`). That of Postgres jumps on some machines: under Docker Desktop on Windows, by
 * one to three seconds about every half minute, back or forward, as the host sets its virtual
 * machine right. Back, a run just triggered was not due any more; forward, a lease that its worker
 * was renewing expired.
 *
 * The SQL of the engine calls `clock_timestamp()`, `statement_timestamp()` and `now()` unqualified;
 * with `pg_catalog` last in the `search_path`, Postgres takes those of `global-setup.ts`. The default
 * of a column, such as `created_at`, keeps the clock of Postgres.
 */
export const TEST_CLOCK = "-c search_path=wf_robustness,pg_catalog,public";

/** What the workflows of the tests leave behind, outside of the tables of the engine. */
export const effects = pgSchema("wf_robustness").table("effects", {
  id: bigint({ mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
  name: text().notNull(),
  idempotencyKey: text("idempotency_key"),
});

export async function recordEffect(db: WorkflowDb, name: string, idempotencyKey?: string) {
  await db.insert(effects).values({ name, idempotencyKey });
}

export function testWorkflow(
  slug: string,
  run: (ctx: WorkflowContext, input: unknown) => Promise<unknown>,
  trigger: WorkflowTrigger = { type: "cron" },
) {
  return defineWorkflow({ slug, trigger, input: z.unknown(), run });
}

export function testEvent(name: string): EventDefinition {
  return defineEvent(name, z.looseObject({}));
}

/** An external call, then a write in the transaction of its checkpoint. */
export const paymentWorkflow = testWorkflow("robustness-payment", async (ctx) => {
  const paid = await ctx.step("external", async ({ idempotencyKey }) => {
    await recordEffect(ctx.db, "external", idempotencyKey);
    return "paid";
  });
  await ctx.step(
    "ledger",
    async ({ idempotencyKey }) => {
      await recordEffect(ctx.db, "ledger", idempotencyKey);
      return "written";
    },
    { transactional: true },
  );
  return paid;
});

const NAP = "800ms";

/** A step, a sleep, a step. */
export const napWorkflow = testWorkflow("robustness-nap", async (ctx) => {
  await ctx.step("before", async () => {
    await recordEffect(ctx.db, "before");
    return 1;
  });
  await ctx.sleep("nap", NAP);
  await ctx.step("after", async () => {
    await recordEffect(ctx.db, "after");
    return 2;
  });
  return "rested";
});

export const childWorkflows = [paymentWorkflow, napWorkflow];
