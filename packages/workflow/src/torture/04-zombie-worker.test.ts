import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { FaultPlan } from "../faults";
import { recordEffect, testWorkflow } from "../testing/fixtures";
import { useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

/** A worker that stops renewing its lease, as one whose event loop is stuck. */
const ZOMBIE = { heartbeatMs: 3_600_000, roles: false } as const;

describe("4.6 #4: a zombie worker, whose lease expires during a long step", () => {
  it("has its writes rejected, and the run ends on another worker", async () => {
    const entered = t.latch();
    const resume = t.latch();
    let calls = 0;
    let afterCalls = 0;
    const workflow = testWorkflow("long", async (ctx) => {
      const who = await ctx.step("long", async () => {
        calls += 1;
        if (calls === 1) {
          entered.open();
          await resume.opened;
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
    await entered.opened;
    await t.waitUntilLeaseExpires(runId);
    expect(await survivor.execute(runId)).toBe("completed");

    resume.open();
    expect(await stuck).toBe("lease-lost");

    const run = await t.runOf(runId);
    expect(run.status).toBe("completed");
    expect(run.output).toBe("survivor");
    expect((await t.stepOf(runId, "long")).output).toBe("survivor");
    expect(afterCalls).toBe(1);
  });

  it("has its writes rejected while the new owner is still at work", async () => {
    const entered = t.latch();
    const resume = t.latch();
    const takenOver = t.latch();
    const finish = t.latch();
    let calls = 0;
    const workflow = testWorkflow("long", (ctx) =>
      ctx.step("long", async () => {
        calls += 1;
        if (calls === 1) {
          entered.open();
          await resume.opened;
          return "zombie";
        }
        takenOver.open();
        await finish.opened;
        return "survivor";
      }),
    );
    const zombie = await t.engine({ workflows: [workflow], ...ZOMBIE });
    const survivor = await t.engine({ workflows: [workflow], roles: false });
    const runId = await zombie.trigger(workflow.slug, {});

    const stuck = zombie.execute(runId);
    await entered.opened;
    await t.waitUntilLeaseExpires(runId);
    const running = survivor.execute(runId);
    await takenOver.opened;

    resume.open();
    expect(await stuck).toBe("lease-lost");
    expect((await t.stepOf(runId, "long")).status).toBe("running");
    expect((await t.runOf(runId)).leaseOwner).toBe(survivor.workerId);

    finish.open();
    expect(await running).toBe("completed");
    expect((await t.runOf(runId)).output).toBe("survivor");
  });

  it("has a step in the transaction of its checkpoint rolled back", async () => {
    const entered = t.latch();
    const resume = t.latch();
    let calls = 0;
    const workflow = testWorkflow("long", (ctx) =>
      ctx.step(
        "write",
        async () => {
          calls += 1;
          const name = calls === 1 ? "zombie" : "survivor";
          await recordEffect(ctx.db, name);
          if (calls === 1) {
            entered.open();
            await resume.opened;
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
    await entered.opened;
    await t.waitUntilLeaseExpires(runId);
    expect(await survivor.execute(runId)).toBe("completed");

    resume.open();
    expect(await stuck).toBe("lease-lost");

    expect(await t.effectsOf("zombie")).toHaveLength(0);
    expect(await t.effectsOf("survivor")).toHaveLength(1);
    expect((await t.runOf(runId)).output).toBe("survivor");
  });

  // A transaction opened before the lease expired: `now()` would still say it is valid.
  it.each([
    ["a plain step", false],
    ["a step in the transaction of its checkpoint", true],
  ])(
    "has its checkpoint rejected once its lease expired, even with no taker: %s",
    async (_kind, transactional) => {
      const entered = t.latch();
      const resume = t.latch();
      let calls = 0;
      const workflow = testWorkflow("long", (ctx) =>
        ctx.step(
          "long",
          async () => {
            calls += 1;
            await recordEffect(ctx.db, "written");
            if (calls === 1) {
              entered.open();
              await resume.opened;
            }
            return calls;
          },
          { transactional },
        ),
      );
      const zombie = await t.engine({ workflows: [workflow], ...ZOMBIE });
      const runId = await zombie.trigger(workflow.slug, {});

      const stuck = zombie.execute(runId);
      await entered.opened;
      await t.waitUntilLeaseExpires(runId);
      resume.open();

      expect(await stuck).toBe("lease-lost");
      expect((await t.runOf(runId)).status).toBe("running");
      expect((await t.stepsOf(runId)).filter((step) => step.status === "completed")).toEqual([]);

      expect(await zombie.execute(runId)).toBe("completed");
      expect((await t.runOf(runId)).output).toBe(2);
    },
  );

  it("cannot suspend a run that another worker has taken over", async () => {
    const entered = t.latch();
    const resume = t.latch();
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
        action: async () => {
          entered.open();
          await resume.opened;
        },
      }),
    });
    const survivor = await t.engine({ workflows: [workflow], roles: false });
    const runId = await zombie.trigger(workflow.slug, {});

    const stuck = zombie.execute(runId);
    await entered.opened;
    await t.waitUntilLeaseExpires(runId);
    expect(await survivor.execute(runId)).toBe("suspended");
    const suspended = await t.runOf(runId);

    resume.open();
    expect(await stuck).toBe("lease-lost");

    const run = await t.runOf(runId);
    expect(run.status).toBe("sleeping");
    expect(run.wakeAt).toEqual(suspended.wakeAt);
  });

  it("does not happen to a worker that renews its lease during a long step", async () => {
    const release = t.latch();
    let calls = 0;
    const workflow = testWorkflow("long", (ctx) =>
      ctx.step("long", async () => {
        calls += 1;
        await release.opened;
        return "done";
      }),
    );
    const timings = { leaseMs: 600, heartbeatMs: 100, roles: false } as const;
    const worker = await t.engine({ workflows: [workflow], ...timings });
    const other = await t.engine({ workflows: [workflow], ...timings });
    const runId = await worker.trigger(workflow.slug, {});

    const running = worker.execute(runId);
    await waitUntil("the step to start", async () => calls === 1);

    // Three times the lease.
    const end = performance.now() + 1800;
    while (performance.now() < end) {
      expect(await other.execute(runId)).toBe("not-claimed");
      await delay(50);
    }

    release.open();
    expect(await running).toBe("completed");
    expect(calls).toBe(1);
  });
});
