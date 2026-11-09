import { describe, expect, it } from "vitest";

import { FaultPlan } from "../faults";
import { paymentWorkflow, recordEffect, testEvent, testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

describe("a crash after a step ran, before its checkpoint", () => {
  it("runs the step again, with the same idempotency key", async () => {
    const keys: string[] = [];
    const workflow = testWorkflow("charge", (ctx) =>
      ctx.step("charge", async ({ idempotencyKey }) => {
        keys.push(idempotencyKey);
        return "paid";
      }),
    );
    const engine = await t.engine({
      workflows: [workflow],
      faults: new FaultPlan({ point: "before-checkpoint", stepKey: "charge" }),
    });

    const runId = await engine.trigger(workflow.slug, {});
    const run = await t.waitForRun(runId, "completed");

    expect(run.output).toBe("paid");
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[0]).toContain(runId);
    expect(keys[0]).toContain("charge");
  });

  it("leaves the lease of the dead worker in place, until it expires", async () => {
    const workflow = testWorkflow("charge", (ctx) => ctx.step("charge", async () => "paid"));
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      // Long enough to see the lease still there, on a busy machine.
      leaseMs: 1500,
      faults: new FaultPlan({ point: "before-checkpoint", stepKey: "charge" }),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");

    const run = await t.runOf(runId);
    expect(run.status).toBe("running");
    expect(run.leaseOwner).not.toBeNull();
    expect(await engine.execute(runId)).toBe("not-claimed");

    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");
  });

  it("never applies twice a step run in the transaction of its checkpoint", async () => {
    let calls = 0;
    const workflow = testWorkflow("ledger", (ctx) =>
      ctx.step(
        "write",
        async () => {
          calls += 1;
          await recordEffect(ctx.db, "ledger");
          return "written";
        },
        { transactional: true },
      ),
    );
    const engine = await t.engine({
      workflows: [workflow],
      faults: new FaultPlan({ point: "before-checkpoint", stepKey: "write" }),
    });

    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "completed");

    expect(calls).toBe(2);
    expect(await t.effectsOf("ledger")).toHaveLength(1);
  });

  it("loses a transactional step and its emissions together when the commit does not happen", async () => {
    const workflow = testWorkflow("ledger", (ctx) =>
      ctx.step(
        "write",
        async () => {
          await recordEffect(ctx.db, "ledger");
          await ctx.emit("ledger.written", { ok: true });
          return "written";
        },
        { transactional: true },
      ),
    );
    const engine = await t.engine({
      workflows: [workflow],
      events: [testEvent("ledger.written")],
      roles: false,
      faults: new FaultPlan({ point: "before-commit", stepKey: "write" }),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");

    expect(await t.effectsOf("ledger")).toHaveLength(0);
    expect(await t.occurrencesOf("ledger.written")).toHaveLength(0);
    expect((await t.stepsOf(runId)).filter((step) => step.status === "completed")).toEqual([]);

    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");

    expect(await t.effectsOf("ledger")).toHaveLength(1);
    expect(await t.occurrencesOf("ledger.written")).toHaveLength(1);
  });

  it("does not run again a step whose checkpoint is committed", async () => {
    let calls = 0;
    const workflow = testWorkflow("charge", (ctx) =>
      ctx.step("charge", async () => {
        calls += 1;
        return "paid";
      }),
    );
    const plan = new FaultPlan({ point: "after-checkpoint", stepKey: "charge" });
    const engine = await t.engine({ workflows: [workflow], faults: plan });

    const runId = await engine.trigger(workflow.slug, {});
    const run = await t.waitForRun(runId, "completed");

    expect(plan.fired).toHaveLength(1);
    expect(calls).toBe(1);
    expect(run.output).toBe("paid");
  });

  describe("with a worker killed by SIGKILL", () => {
    it("runs an external step again, with the same key, on another worker", async () => {
      const doomed = await t.spawnWorker({
        workerId: "doomed",
        hang: { point: "before-checkpoint", stepKey: "external" },
      });
      const producer = await t.engine({ workflows: [paymentWorkflow], roles: false });
      const runId = await producer.trigger(paymentWorkflow.slug, {});

      await doomed.received("hanging");
      await doomed.kill();

      expect(await t.effectsOf("external")).toHaveLength(1);
      expect((await t.stepsOf(runId)).filter((step) => step.status === "completed")).toEqual([]);

      await t.spawnWorker({ workerId: "survivor" });
      const run = await t.waitForRun(runId, "completed");

      expect(run.output).toBe("paid");
      const external = await t.effectsOf("external");
      expect(external).toHaveLength(2);
      expect(external[1]?.idempotencyKey).toBe(external[0]?.idempotencyKey);
      expect(await t.effectsOf("ledger")).toHaveLength(1);
    });

    it("applies once a step whose open transaction died with the worker", async () => {
      const doomed = await t.spawnWorker({
        workerId: "doomed",
        hang: { point: "before-checkpoint", stepKey: "ledger" },
      });
      const producer = await t.engine({ workflows: [paymentWorkflow], roles: false });
      const runId = await producer.trigger(paymentWorkflow.slug, {});

      await doomed.received("hanging");
      await doomed.kill();

      await t.spawnWorker({ workerId: "survivor" });
      await t.waitForRun(runId, "completed");

      expect(await t.effectsOf("external")).toHaveLength(1);
      expect(await t.effectsOf("ledger")).toHaveLength(1);
    });
  });
});
