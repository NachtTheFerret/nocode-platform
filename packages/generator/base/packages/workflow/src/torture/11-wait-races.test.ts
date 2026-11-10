import { setTimeout as delay } from "node:timers/promises";

import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { FaultPlan } from "../faults";
import { testEvent, testWorkflow } from "../testing/fixtures";
import { useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

const paid = testEvent("order.paid");

/**
 * The dispatcher is done with an emission, or blocked behind the lock of its run. The filter on
 * the query leaves out the heartbeat, whose UPDATE blocks on the same row.
 */
async function dispatchedOrBlocked(occurrenceId: string) {
  const { rows } = await t.db.execute<{ settled: boolean }>(sql`
    select exists (
        select 1 from wf.event_occurrences where id = ${occurrenceId} and dispatched_at is not null
      ) or exists (
        select 1 from pg_stat_activity
        where datname = current_database()
          and wait_event_type = 'Lock'
          and query ilike '%for no key update%'
      ) as settled
  `);
  return rows[0]?.settled;
}

/**
 * Between the steps of a waitFor, an emission can come and be dispatched. The timeout is far off:
 * if the emission is lost, the run does not end within the test.
 */
describe("an emission that arrives while a waitFor is being set up", () => {
  it("is not lost after the wait is registered, before it looks", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "60s" }),
    );
    const plan = new FaultPlan();
    const engine = await t.engine({ workflows: [workflow], events: [paid], faults: plan });
    plan.arm({
      point: "wait-registered",
      action: async () => {
        const occurrence = await engine.emit("order.paid", { n: 1 });
        await t.waitForDispatch(occurrence);
      },
    });

    const runId = await engine.trigger(workflow.slug, {});

    expect((await t.waitForRun(runId, "completed")).output).toEqual({ n: 1 });
    expect(plan.fired.map((fault) => fault.point)).toEqual(["wait-registered"]);
  });

  // Inside the transaction that looked: the dispatcher must block on the run row until it commits,
  // then find the run `waiting` and wake it. Waiting for the dispatch here would never end.
  it("is not lost after it looked, before the run suspends", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "60s" }),
    );
    const plan = new FaultPlan();
    const engine = await t.engine({ workflows: [workflow], events: [paid], faults: plan });
    plan.arm({
      point: "before-suspend",
      stepKey: "paid",
      action: async () => {
        const occurrence = await engine.emit("order.paid", { n: 1 });
        await waitUntil("the dispatcher to block on the run", () =>
          dispatchedOrBlocked(occurrence),
        );
      },
    });

    const runId = await engine.trigger(workflow.slug, {});

    expect((await t.waitForRun(runId, "completed")).output).toEqual({ n: 1 });
    expect(plan.fired.map((fault) => fault.point)).toEqual(["before-suspend"]);
  });

  // The foreign key of the wait takes a lock on the emission: if the dispatcher's excludes it,
  // the worker waits for the dispatcher while the dispatcher waits for the row of the run.
  it("can be consumed while the dispatcher is still holding it", async () => {
    const workflow = testWorkflow("wait", (ctx) =>
      ctx.waitFor("paid", "order.paid", { timeout: "60s" }),
    );
    const options = { workflows: [workflow], events: [paid], roles: false } as const;
    const worker = await t.engine(options);
    const plan = new FaultPlan();
    const dispatcher = await t.engine({ ...options, faults: plan });
    const runId = await worker.trigger(workflow.slug, {});
    const occurrence = await worker.emit("order.paid", { n: 1 });

    let outcome: string | undefined;
    plan.arm({
      point: "dispatcher-before-commit",
      action: async () => {
        outcome = await Promise.race([worker.execute(runId), delay(3000, "blocked")]);
      },
    });
    await dispatcher.dispatchOnce();

    expect(outcome).toBe("completed");
    expect((await t.stepOf(runId, "paid")).matchedOccurrenceId).toBe(occurrence);
  });
});
