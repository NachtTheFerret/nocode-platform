import { describe, expect, it } from "vitest";

import { FaultPlan } from "../faults";
import { testWorkflow } from "../testing/fixtures";
import { testEvent, useHarness } from "../testing/harness";

const t = useHarness();

const signal = testEvent("signal");

const CRASH_AT_NEXT = { point: "before-checkpoint", stepKey: "next" } as const;

describe("a replay", () => {
  it("does not emit again what the first execution emitted", async () => {
    const workflow = testWorkflow("emitter", async (ctx) => {
      await ctx.emit("signal", { n: 1 });
      await ctx.emit("signal", { n: 2 });
      await ctx.step("next", async () => 1);
      return "done";
    });
    const engine = await t.engine({
      workflows: [workflow],
      events: [signal],
      roles: false,
      faults: new FaultPlan(CRASH_AT_NEXT),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");

    const occurrences = await t.occurrencesOf("signal");
    expect(occurrences.map((occurrence) => occurrence.payload)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(occurrences[0]?.sourceRunId).toBe(runId);
    expect(occurrences[0]?.sourceStepKey).toBeTruthy();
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
      const engine = await t.engine({
        workflows: [workflow],
        roles: false,
        faults: new FaultPlan(CRASH_AT_NEXT),
      });
      const runId = await engine.trigger(workflow.slug, {});

      expect(await engine.execute(runId)).toBe("crashed");
      await t.waitUntilLeaseExpires(runId);
      expect(await engine.execute(runId)).toBe("completed");

      expect(calls).toBe(1);
      expect(seen).toHaveLength(2);
      expect(seen[0]).toEqual(value);
      expect(seen[1]).toEqual(value);
    },
  );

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
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan(CRASH_AT_NEXT),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");

    expect(calls).toBe(1);
    expect((await t.runOf(runId)).output).toContain("boom");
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

    const keys = (await t.stepsOf(runId))
      .map((step) => step.stepKey)
      .filter((key) => !key.includes("emit"))
      .toSorted();
    expect(keys).toEqual(["check.then.fail", "notify[0].send-mail", "notify[1].send-mail"]);

    const sources = (await t.occurrencesOf("signal")).map((occurrence) => occurrence.sourceStepKey);
    expect(sources[0]).toMatch(/^notify\[0\]\./);
    expect(sources[1]).toMatch(/^notify\[1\]\./);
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
