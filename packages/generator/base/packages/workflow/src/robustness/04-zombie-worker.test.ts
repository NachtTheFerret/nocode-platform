import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { FaultPlan } from "../faults";
import { recordEffect, testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

/** A worker that stops renewing its lease, as one whose event loop is stuck. */
const ZOMBIE = { heartbeatMs: 3_600_000, roles: false } as const;

describe("a zombie worker, whose lease expires during a long step", () => {
  it("has its writes rejected, and the run ends on another worker", async () => {
    const gate = t.gate();
    let calls = 0;
    let afterCalls = 0;
    const workflow = testWorkflow("long", async (ctx) => {
      const who = await ctx.step("long", async () => {
        calls += 1;
        if (calls === 1) {
          await gate.hold();
          return "zombie";
        }
        return "survivor";
      });
      await ctx.step("after", async () => {
        afterCalls += 1;
        return 1;
      });
      return who;
    });
    const zombie = await t.engine({ workflows: [workflow], ...ZOMBIE });
    const survivor = await t.engine({ workflows: [workflow], roles: false });
    const runId = await zombie.trigger(workflow.slug, {});

    const stuck = zombie.execute(runId);
    await gate.reached;
    await t.waitUntilLeaseExpires(runId);
    expect(await survivor.execute(runId)).toBe("completed");

    gate.release();
    expect(await stuck).toBe("lease-lost");

    const run = await t.runOf(runId);
    expect(run.status).toBe("completed");
    expect(run.output).toBe("survivor");
    expect((await t.stepOf(runId, "long")).output).toBe("survivor");
    expect(afterCalls).toBe(1);
  });

  it("has its writes rejected while the new owner is still at work", async () => {
    const firstExecution = t.gate();
    const secondExecution = t.gate();
    let calls = 0;
    const workflow = testWorkflow("long", (ctx) =>
      ctx.step("long", async () => {
        calls += 1;
        if (calls === 1) {
          await firstExecution.hold();
          return "zombie";
        }
        await secondExecution.hold();
        return "survivor";
      }),
    );
    const zombie = await t.engine({ workflows: [workflow], ...ZOMBIE });
    const survivor = await t.engine({ workflows: [workflow], roles: false });
    const runId = await zombie.trigger(workflow.slug, {});

    const stuck = zombie.execute(runId);
    await firstExecution.reached;
    await t.waitUntilLeaseExpires(runId);
    const running = survivor.execute(runId);
    await secondExecution.reached;
    const owner = (await t.runOf(runId)).leaseOwner;

    firstExecution.release();
    expect(await stuck).toBe("lease-lost");
    expect((await t.stepOf(runId, "long")).status).toBe("running");
    expect((await t.runOf(runId)).leaseOwner).toBe(owner);

    secondExecution.release();
    expect(await running).toBe("completed");
    expect((await t.runOf(runId)).output).toBe("survivor");
  });

  it("has a step in the transaction of its checkpoint rolled back", async () => {
    const gate = t.gate();
    let calls = 0;
    const workflow = testWorkflow("long", (ctx) =>
      ctx.step(
        "write",
        async () => {
          calls += 1;
          const name = calls === 1 ? "zombie" : "survivor";
          await recordEffect(ctx.db, name);
          if (calls === 1) {
            await gate.hold();
          }
          return name;
        },
        { transactional: true },
      ),
    );
    const zombie = await t.engine({ workflows: [workflow], ...ZOMBIE });
    const survivor = await t.engine({ workflows: [workflow], roles: false });
    const runId = await zombie.trigger(workflow.slug, {});

    const stuck = zombie.execute(runId);
    await gate.reached;
    await t.waitUntilLeaseExpires(runId);
    expect(await survivor.execute(runId)).toBe("completed");

    gate.release();
    expect(await stuck).toBe("lease-lost");

    expect(await t.effectsOf("zombie")).toHaveLength(0);
    expect(await t.effectsOf("survivor")).toHaveLength(1);
    expect((await t.runOf(runId)).output).toBe("survivor");
  });

  it("has its writes rejected when the new owner is another execution of the same process", async () => {
    const firstExecution = t.gate();
    const secondExecution = t.gate();
    let calls = 0;
    const workflow = testWorkflow("long", (ctx) =>
      ctx.step(
        "write",
        async () => {
          calls += 1;
          if (calls === 1) {
            await recordEffect(ctx.db, "first");
            await firstExecution.hold();
            return "first";
          }
          await recordEffect(ctx.db, "second");
          await secondExecution.hold();
          return "second";
        },
        { transactional: true },
      ),
    );
    // Nothing renews the lease of the second execution either: it must outlast the end of the test.
    const engine = await t.engine({ workflows: [workflow], ...ZOMBIE, leaseMs: 1500 });
    const runId = await engine.trigger(workflow.slug, {});

    const first = engine.execute(runId);
    await firstExecution.reached;
    await t.waitUntilLeaseExpires(runId);
    const second = engine.execute(runId);
    await secondExecution.reached;

    firstExecution.release();
    expect(await first).toBe("lease-lost");

    secondExecution.release();
    expect(await second).toBe("completed");
    expect((await t.runOf(runId)).output).toBe("second");
    expect(await t.effectsOf("first")).toHaveLength(0);
    expect(await t.effectsOf("second")).toHaveLength(1);
  });

  // A transaction opened before the lease expired: `now()` would still say it is valid.
  it.each([
    ["a plain step", false],
    ["a step in the transaction of its checkpoint", true],
  ])(
    "has its checkpoint rejected once its lease expired, even with no taker: %s",
    async (_kind, transactional) => {
      const gate = t.gate();
      let calls = 0;
      const workflow = testWorkflow("long", (ctx) =>
        ctx.step(
          "long",
          async () => {
            calls += 1;
            await recordEffect(ctx.db, "written");
            if (calls === 1) {
              await gate.hold();
            }
            return calls;
          },
          { transactional },
        ),
      );
      const zombie = await t.engine({ workflows: [workflow], ...ZOMBIE });
      const runId = await zombie.trigger(workflow.slug, {});

      const stuck = zombie.execute(runId);
      await gate.reached;
      await t.waitUntilLeaseExpires(runId);
      gate.release();

      expect(await stuck).toBe("lease-lost");
      expect((await t.runOf(runId)).status).toBe("running");
      expect((await t.stepsOf(runId)).filter((step) => step.status === "completed")).toEqual([]);

      expect(await zombie.execute(runId)).toBe("completed");
      expect(await t.effectsOf("written")).toHaveLength(transactional ? 1 : 2);
      expect((await t.runOf(runId)).output).toBe(2);
    },
  );

  it("cannot suspend a run that another worker has taken over", async () => {
    const gate = t.gate();
    const workflow = testWorkflow("sleeper", async (ctx) => {
      await ctx.sleep("nap", "1s");
      return "rested";
    });
    const zombie = await t.engine({
      workflows: [workflow],
      ...ZOMBIE,
      faults: new FaultPlan({
        point: "before-suspend",
        stepKey: "nap",
        action: () => gate.hold(),
      }),
    });
    const survivor = await t.engine({ workflows: [workflow], roles: false });
    const runId = await zombie.trigger(workflow.slug, {});

    const stuck = zombie.execute(runId);
    await gate.reached;
    await t.waitUntilLeaseExpires(runId);
    expect(await survivor.execute(runId)).toBe("suspended");
    const suspended = await t.runOf(runId);

    gate.release();
    expect(await stuck).toBe("lease-lost");

    const run = await t.runOf(runId);
    expect(run.status).toBe("sleeping");
    expect(run.wakeAt).toEqual(suspended.wakeAt);
  });

  it("does not happen to a worker that renews its lease during a long step", async () => {
    const gate = t.gate();
    let calls = 0;
    const workflow = testWorkflow("long", (ctx) =>
      ctx.step("long", async () => {
        calls += 1;
        // Only the first one: a worker that took the run over ends it, and the test says so.
        if (calls === 1) {
          await gate.hold();
        }
        return "done";
      }),
    );
    // Long beside the heartbeat: a busy machine may hold up several in a row.
    const leaseMs = 1500;
    const timings = { leaseMs, heartbeatMs: 100, roles: false } as const;
    const worker = await t.engine({ workflows: [workflow], ...timings });
    const other = await t.engine({ workflows: [workflow], ...timings });
    const runId = await worker.trigger(workflow.slug, {});

    const running = worker.execute(runId);
    expect(await Promise.race([gate.reached.then(() => "at work"), running])).toBe("at work");

    const end = performance.now() + 2 * leaseMs;
    while (performance.now() < end) {
      expect(await other.execute(runId)).toBe("not-claimed");
      await delay(50);
    }

    gate.release();
    expect(await running).toBe("completed");
    expect(calls).toBe(1);
  });
});
