import { describe, expect, it } from "vitest";

import type { WorkflowContext } from "../context";
import { testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

/** A step that fails `failures` times, then succeeds, followed by another step. */
function flaky(failures: number, attempts?: number) {
  const calls = { flaky: 0, after: 0 };
  const workflow = testWorkflow("flaky", async (ctx: WorkflowContext) => {
    const value = await ctx.step(
      "flaky",
      async () => {
        calls.flaky += 1;
        if (calls.flaky <= failures) {
          throw new Error(`boom ${calls.flaky}`);
        }
        return "fine";
      },
      { attempts, backoff: "20ms" },
    );
    await ctx.step("after", async () => {
      calls.after += 1;
      return 1;
    });
    return value;
  });
  return { workflow, calls };
}

describe("4.6 #10: a step that fails", () => {
  it("succeeds on the third of three attempts, and so does the run", async () => {
    const { workflow, calls } = flaky(2, 3);
    const engine = await t.engine({ workflows: [workflow] });

    const runId = await engine.trigger(workflow.slug, {});
    const run = await t.waitForRun(runId, "completed");

    expect(run.output).toBe("fine");
    expect(calls).toEqual({ flaky: 3, after: 1 });
    const step = await t.stepOf(runId, "flaky");
    expect(step.status).toBe("completed");
    expect(step.attempts).toBe(3);
    expect(step.output).toBe("fine");
  });

  it("fails the run once its attempts are spent", async () => {
    const { workflow, calls } = flaky(3, 3);
    const engine = await t.engine({ workflows: [workflow] });

    const runId = await engine.trigger(workflow.slug, {});
    const run = await t.waitForRun(runId, "failed");

    expect(calls).toEqual({ flaky: 3, after: 0 });
    expect(JSON.stringify(run.error)).toContain("boom 3");
    expect(run.finishedAt).toBeInstanceOf(Date);
    expect(run.leaseOwner).toBeNull();
    const step = await t.stepOf(runId, "flaky");
    expect(step.status).toBe("failed");
    expect(step.attempts).toBe(3);
    expect(JSON.stringify(step.error)).toContain("boom 3");
  });

  it("makes one attempt by default", async () => {
    const { workflow, calls } = flaky(1);
    const engine = await t.engine({ workflows: [workflow] });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(calls.flaky).toBe(1);
  });

  it("gives the worker back during the backoff, and keeps the attempts", async () => {
    let calls = 0;
    const workflow = testWorkflow("flaky", (ctx) =>
      ctx.step(
        "flaky",
        async () => {
          calls += 1;
          if (calls === 1) {
            throw new Error("boom");
          }
          return "fine";
        },
        { attempts: 2, backoff: "1s" },
      ),
    );
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");

    const run = await t.runOf(runId);
    expect(run.status).toBe("sleeping");
    expect(run.leaseOwner).toBeNull();
    const step = await t.stepOf(runId, "flaky");
    expect(step.attempts).toBe(1);
    expect(JSON.stringify(step.error)).toContain("boom");
    expect(await engine.execute(runId)).toBe("not-claimed");

    await t.waitUntilDue(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect(calls).toBe(2);
    expect((await t.stepOf(runId, "flaky")).attempts).toBe(2);
  });

  it("fails the run when the workflow throws between its steps", async () => {
    const workflow = testWorkflow("thrower", async (ctx) => {
      await ctx.step("only", async () => 1);
      throw new Error("not in a step");
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(JSON.stringify(run.error)).toContain("not in a step");
  });
});
