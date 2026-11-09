import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import type { WorkflowContext } from "../context";
import { FaultPlan } from "../faults";
import type { EventDefinition, WorkflowDefinition } from "../registry";
import { testEvent, testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

const signal = testEvent("signal");

const CRASH_AT_NEXT = { point: "before-checkpoint", stepKey: "next" } as const;

/** A run that crashes at its step `next`, then is replayed to its end. Returns its id. */
async function crashAtNextThenReplay(
  workflow: WorkflowDefinition,
  events: EventDefinition[] = [],
): Promise<string> {
  const engine = await t.engine({
    workflows: [workflow],
    events,
    roles: false,
    faults: new FaultPlan(CRASH_AT_NEXT),
  });
  const runId = await engine.trigger(workflow.slug, {});

  expect(await engine.execute(runId)).toBe("crashed");
  await t.waitUntilLeaseExpires(runId);
  expect(await engine.execute(runId)).toBe("completed");
  return runId;
}

describe("a replay", () => {
  it("does not emit again what the first execution emitted", async () => {
    const workflow = testWorkflow("emitter", async (ctx) => {
      await ctx.emit("signal", { n: 1 });
      await ctx.emit("signal", { n: 2 });
      await ctx.step("next", async () => 1);
      return "done";
    });

    const runId = await crashAtNextThenReplay(workflow, [signal]);

    const occurrences = await t.occurrencesOf("signal");
    expect(occurrences.map((occurrence) => occurrence.payload)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(occurrences[0]?.sourceRunId).toBe(runId);
    expect(occurrences[0]?.sourceStepKey).toBe("emit:signal#0");
  });

  it.each<[string, unknown]>([
    ["undefined", undefined],
    ["null", null],
    ["zero", 0],
    ["an empty string", ""],
    ["false", false],
    ["a date", new Date("2026-01-02T03:04:05.678Z")],
    ["a bigint", 12_345_678_901_234_567_890n],
    ["nested values", { at: new Date(0), list: [{ big: 1n }, null], text: "plain" }],
    ["values that look encoded", { $date: "not a date", $bigint: "nor that", $wf: { $date: 1 } }],
  ])(
    "gives the same value as the first execution, without running the step: %s",
    async (_name, value) => {
      const seen: unknown[] = [];
      let calls = 0;
      const workflow = testWorkflow("value", async (ctx) => {
        seen.push(
          await ctx.step("value", async () => {
            calls += 1;
            return value;
          }),
        );
        await ctx.step("next", async () => 1);
        return "done";
      });

      await crashAtNextThenReplay(workflow);

      expect(calls).toBe(1);
      expect(seen).toHaveLength(2);
      expect(seen[0]).toEqual(value);
      expect(seen[1]).toEqual(value);
    },
  );

  it.each([
    ["a plain step", false],
    ["a step in the transaction of its checkpoint", true],
  ])(
    "gives the keys of an object in the order of the replay, as jsonb reorders them: %s",
    async (_kind, transactional) => {
      const keys: string[][] = [];
      const workflow = testWorkflow("ordered", async (ctx) => {
        keys.push(
          Object.keys(await ctx.step("value", async () => ({ zeta: 1, b: 2 }), { transactional })),
        );
        await ctx.step("next", async () => 1);
        return "done";
      });

      await crashAtNextThenReplay(workflow);

      expect(keys).toHaveLength(2);
      expect(keys[0]).toEqual(keys[1]);
    },
  );

  it("gives what JSON cannot keep the same way the first time as on a replay", async () => {
    const seen: unknown[] = [];
    const workflow = testWorkflow("value", async (ctx) => {
      seen.push(await ctx.step("value", async () => ({ map: new Map([[1, 2]]), nan: Number.NaN })));
      await ctx.step("next", async () => 1);
      return "done";
    });

    await crashAtNextThenReplay(workflow);

    expect(seen).toEqual([
      { map: {}, nan: null },
      { map: {}, nan: null },
    ]);
  });

  it("throws again the failure of a step, without running it", async () => {
    let calls = 0;
    const workflow = testWorkflow("broken", async (ctx) => {
      let caught = "";
      try {
        await ctx.step("broken", async () => {
          calls += 1;
          throw new Error("boom");
        });
      } catch (error) {
        caught = (error as Error).message;
      }
      await ctx.step("next", async () => 1);
      return caught;
    });

    const runId = await crashAtNextThenReplay(workflow);

    expect(calls).toBe(1);
    expect((await t.runOf(runId)).output).toContain("boom");
  });
});

describe("the journal of a step", () => {
  it("shows how long a transactional step took", async () => {
    const workflow = testWorkflow("slow", (ctx) =>
      ctx.step(
        "slow",
        async () => {
          // On the clock of Postgres, the one the journal is written with.
          await ctx.db.execute(sql`select pg_sleep(0.1)`);
        },
        { transactional: true },
      ),
    );
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("completed");

    const step = await t.stepOf(runId, "slow");
    expect(Number(step.finishedAt) - Number(step.startedAt)).toBeGreaterThanOrEqual(100);
  });
});

describe("the keys of the steps", () => {
  it("are paths, with a context per iteration and per branch", async () => {
    const workflow = testWorkflow("paths", async (ctx) => {
      for (const index of [0, 1]) {
        const iteration = ctx.scope(`notify[${index}]`);
        await iteration.step("send-mail", async () => index);
        await iteration.emit("signal", { index });
      }
      await ctx
        .scope("check")
        .scope("then")
        .step("fail", async () => "failed");
      return "done";
    });
    const engine = await t.engine({ workflows: [workflow], events: [signal] });
    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, "completed");

    const keys = (await t.stepsOf(runId)).map((step) => step.stepKey).toSorted();
    expect(keys).toEqual([
      "check.then.fail",
      "notify[0].emit:signal#0",
      "notify[0].send-mail",
      "notify[1].emit:signal#0",
      "notify[1].send-mail",
    ]);
  });
});

describe("an id used twice in a run", () => {
  const USED_TWICE = { message: expect.stringContaining("used twice") };

  it.each<[string, (ctx: WorkflowContext) => Promise<unknown>]>([
    [
      "by two steps",
      async (ctx) => {
        await ctx.step("x", async () => 1);
        await ctx.step("x", async () => 2);
      },
    ],
    [
      "by a loop that forgets ctx.scope",
      async (ctx) => {
        for (const index of [0, 1]) {
          await ctx.step("item", async () => index);
        }
      },
    ],
    [
      "by a step and a wait",
      async (ctx) => {
        await ctx.step("x", async () => 1);
        await ctx.waitFor("x", "signal", { timeout: "1s" });
      },
    ],
  ])("fails the run: %s", async (_name, run) => {
    const workflow = testWorkflow("twice", run);
    const engine = await t.engine({ workflows: [workflow], events: [signal], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("failed");

    expect((await t.runOf(runId)).error).toMatchObject(USED_TWICE);
  });

  it("fails the run when the first of two sleeps is over", async () => {
    const workflow = testWorkflow("twice", async (ctx) => {
      await ctx.sleep("x", "1ms");
      await ctx.sleep("x", "1ms");
    });
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");
    await t.waitUntilDue(runId);
    expect(await engine.execute(runId)).toBe("failed");

    expect((await t.runOf(runId)).error).toMatchObject(USED_TWICE);
  });

  it("is not what a replay of a correct workflow does", async () => {
    let calls = 0;
    const workflow = testWorkflow("correct", async (ctx) => {
      for (const index of [0, 1]) {
        await ctx.scope(`item[${index}]`).step("x", async () => {
          calls += 1;
          return index;
        });
      }
      await ctx.step("next", async () => 1);
      return "done";
    });

    await crashAtNextThenReplay(workflow);

    expect(calls).toBe(2);
  });
});

describe("the limit on the output of a step", () => {
  // The encoded output is what counts, in bytes: 64 is the two quotes and 62 bytes of text.
  it.each<[string, string, string]>([
    ["at the limit", "x".repeat(62), "completed"],
    ["over the limit", "x".repeat(63), "failed"],
    ["at the limit, in multibyte characters", "é".repeat(31), "completed"],
    ["over the limit, in multibyte characters", `${"é".repeat(31)}x`, "failed"],
  ])("handles an output %s", async (_name, output, status) => {
    const workflow = testWorkflow("capped", (ctx) => ctx.step("big", async () => output));
    const engine = await t.engine({ workflows: [workflow], maxOutputBytes: 64 });

    const runId = await engine.trigger(workflow.slug, {});
    await t.waitForRun(runId, status as "completed" | "failed");

    const step = await t.stepOf(runId, "big");
    expect(step.status).toBe(status);
    // Never truncated: either all of it, or none.
    expect(step.output).toBe(status === "completed" ? output : null);
  });
});
