import { describe, expect, it } from "vitest";

import type { Engine } from "../engine";
import { FaultPlan } from "../faults";
import { testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

/** The app cut in that step, that many times: frozen, or fallen, before the step ends. */
const cutIn = (stepKey: string, times: number) =>
  Array.from({ length: times }, () => ({ point: "before-checkpoint" as const, stepKey }));

/** Takes the run again each time its lease expires, as the catch-up task does. */
async function executions(engine: Engine, runId: string, count: number) {
  const outcomes: string[] = [];
  for (let turn = 0; turn < count; turn += 1) {
    if (turn > 0) await t.waitUntilLeaseExpires(runId);
    outcomes.push(await engine.execute(runId));
  }
  return outcomes;
}

describe("a run whose execution is cut again and again (L8, L10)", () => {
  it("fails at the third cut in the same step, with its attempts left, and says why", async () => {
    let calls = 0;
    const workflow = testWorkflow("freeze", (ctx) =>
      ctx.step(
        "treat",
        async () => {
          calls += 1;
          return "done";
        },
        { attempts: 5 },
      ),
    );
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan(...cutIn("treat", 3)),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await executions(engine, runId, 4)).toEqual(["crashed", "crashed", "crashed", "failed"]);

    expect(calls).toBe(3);
    const why = {
      name: "InterruptedError",
      message:
        "The step was interrupted 3 times in a row before it ended: it was not started again",
    };
    expect((await t.runOf(runId)).error).toMatchObject(why);
    expect(await t.stepOf(runId, "treat")).toMatchObject({
      status: "failed",
      attempts: 1,
      // Started three times: twice after a cut.
      interruptions: 2,
      error: why,
    });

    // The code corrected, a retry starts it again, its cuts forgotten.
    await engine.actions.retry(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect(await t.stepOf(runId, "treat")).toMatchObject({ interruptions: 0 });
    expect(await t.runOf(runId)).toMatchObject({ cuts: 0 });
  });

  it("lets the workflow handle that failure as any other of the step", async () => {
    const workflow = testWorkflow("freeze", (ctx) =>
      ctx.step("treat", async () => "done", { onFailure: { action: "skip", value: "instead" } }),
    );
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan(...cutIn("treat", 3)),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect((await executions(engine, runId, 4)).at(-1)).toBe("completed");
    expect((await t.runOf(runId)).output).toBe("instead");
  });

  it("counts them in a row: a step that ends starts the count again", async () => {
    const workflow = testWorkflow("slow", async (ctx) => {
      await ctx.step("first", async () => "done");
      return ctx.step("second", async () => "done", { transactional: true });
    });
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan(...cutIn("first", 2), ...cutIn("second", 2)),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect((await executions(engine, runId, 5)).at(-1)).toBe("completed");
    // Each says it was done again, the transactional one too, which wrote nothing twice.
    expect(await t.stepOf(runId, "first")).toMatchObject({ attempts: 1, interruptions: 2 });
    expect(await t.stepOf(runId, "second")).toMatchObject({ attempts: 1, interruptions: 2 });
  });

  it("does not count the stop of an app that says it stops, and says the step was done again", async () => {
    const gate = t.gate();
    let held = true;
    const workflow = testWorkflow("long", (ctx) =>
      ctx.step("treat", async () => {
        if (held) await gate.hold();
        return "done";
      }),
    );
    const runId = await (
      await t.engine({ workflows: [workflow], roles: false })
    ).trigger(workflow.slug, {});

    // Three deploys in a row, each in the middle of the step.
    for (let deploy = 0; deploy < 3; deploy += 1) {
      const app = await t.engine({
        workflows: [workflow],
        roles: false,
        // Killed before its lease is renewed: the step still waits, its worker says nothing more.
        heartbeatMs: 60_000,
      });
      void app.execute(runId);
      await expect
        .poll(async () => (await t.stepsOf(runId))[0]?.interruptions)
        .toBe(deploy === 0 ? 0 : deploy);
      await app.stop();
      await t.waitUntilLeaseExpires(runId);
    }
    expect(await t.runOf(runId)).toMatchObject({ cuts: -1 });

    held = false;
    const engine = await t.engine({ workflows: [workflow], roles: false });
    expect(await engine.execute(runId)).toBe("completed");
    expect(await t.stepOf(runId, "treat")).toMatchObject({ interruptions: 3 });
  });

  it("fails a run cut outside of its steps too", async () => {
    const workflow = testWorkflow("freeze", (ctx) => ctx.step("treat", async () => "done"));
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan(
        { point: "after-claim" },
        { point: "after-claim" },
        { point: "after-claim" },
      ),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect((await executions(engine, runId, 4)).at(-1)).toBe("failed");
    expect((await t.runOf(runId)).error).toMatchObject({
      name: "InterruptedError",
      message:
        "The run was interrupted 3 times in a row, outside of its steps: it was not started again",
    });
    await engine.actions.retry(runId);
    expect(await engine.execute(runId)).toBe("completed");
  });
});
