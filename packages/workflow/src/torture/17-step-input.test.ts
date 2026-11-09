import { describe, expect, it } from "vitest";

import { decode } from "../codec";
import { testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

function boom(): Promise<never> {
  return Promise.reject(new Error("boom"));
}

describe("what the journal shows of the input of a step", () => {
  it("keeps what the step works on", async () => {
    const workflow = testWorkflow("input-kept", (ctx) =>
      ctx.step("only", async () => "done", { input: () => ({ order: 1, to: "a@example.com" }) }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const id = await engine.trigger(workflow.slug, {});

    await t.waitForRun(id, "completed");
    expect((await t.stepOf(id, "only")).input).toEqual({ order: 1, to: "a@example.com" });
  });

  it("stays empty without the option", async () => {
    const workflow = testWorkflow("input-none", (ctx) => ctx.step("only", async () => "done"));
    const engine = await t.engine({ workflows: [workflow] });

    const id = await engine.trigger(workflow.slug, {});

    await t.waitForRun(id, "completed");
    expect((await t.stepOf(id, "only")).input).toBeNull();
  });

  it("is there while the step runs: a worker may die before it ends", async () => {
    const gate = t.gate();
    const workflow = testWorkflow("input-running", (ctx) =>
      ctx.step("slow", () => gate.hold(), { input: () => ({ order: 2 }) }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const id = await engine.trigger(workflow.slug, {});
    await gate.reached;

    expect(await t.stepOf(id, "slow")).toMatchObject({ status: "running", input: { order: 2 } });
    gate.release();
    await t.waitForRun(id, "completed");
  });

  it("keeps a date as a date, as the outputs do", async () => {
    const when = new Date("2030-01-02T03:04:05.000Z");
    const workflow = testWorkflow("input-date", (ctx) =>
      ctx.step("only", async () => "done", { input: () => ({ when }) }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const id = await engine.trigger(workflow.slug, {});

    await t.waitForRun(id, "completed");
    expect(decode((await t.stepOf(id, "only")).input)).toEqual({ when });
  });

  it("is there for a step that failed", async () => {
    const workflow = testWorkflow("input-failed", (ctx) =>
      ctx.step("bad", boom, { input: () => ({ order: 3 }) }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const id = await engine.trigger(workflow.slug, {});

    await t.waitForRun(id, "failed");
    expect(await t.stepOf(id, "bad")).toMatchObject({ status: "failed", input: { order: 3 } });
  });

  it("is there for a step that was skipped", async () => {
    const workflow = testWorkflow("input-skipped", (ctx) =>
      ctx.step("bad", boom, {
        input: () => ({ order: 4 }),
        onFailure: { action: "skip", value: null },
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const id = await engine.trigger(workflow.slug, {});

    await t.waitForRun(id, "completed");
    expect(await t.stepOf(id, "bad")).toMatchObject({ status: "skipped", input: { order: 4 } });
  });

  describe("in a transactional step", () => {
    it("is written with its checkpoint", async () => {
      const workflow = testWorkflow("input-transaction", (ctx) =>
        ctx.step("only", async () => "done", {
          transactional: true,
          input: () => ({ order: 5 }),
        }),
      );
      const engine = await t.engine({ workflows: [workflow] });

      const id = await engine.trigger(workflow.slug, {});

      await t.waitForRun(id, "completed");
      expect((await t.stepOf(id, "only")).input).toEqual({ order: 5 });
    });

    it("is there when its transaction rolled back", async () => {
      const workflow = testWorkflow("input-transaction-failed", (ctx) =>
        ctx.step("bad", boom, { transactional: true, input: () => ({ order: 6 }) }),
      );
      const engine = await t.engine({ workflows: [workflow] });

      const id = await engine.trigger(workflow.slug, {});

      await t.waitForRun(id, "failed");
      expect((await t.stepOf(id, "bad")).input).toEqual({ order: 6 });
    });

    it("is there when it was skipped", async () => {
      const workflow = testWorkflow("input-transaction-skipped", (ctx) =>
        ctx.step("bad", boom, {
          transactional: true,
          input: () => ({ order: 8 }),
          onFailure: { action: "skip", value: null },
        }),
      );
      const engine = await t.engine({ workflows: [workflow] });

      const id = await engine.trigger(workflow.slug, {});

      await t.waitForRun(id, "completed");
      expect(await t.stepOf(id, "bad")).toMatchObject({ status: "skipped", input: { order: 8 } });
    });

    it("is there while it waits for its next attempt", async () => {
      const gate = t.gate();
      let attempts = 0;
      const workflow = testWorkflow("input-transaction-retry", (ctx) =>
        ctx.step(
          "flaky",
          async () => {
            attempts += 1;
            if (attempts === 1) {
              throw new Error("boom");
            }
            await gate.hold();
          },
          { transactional: true, attempts: 2, backoff: "5ms", input: () => ({ order: 7 }) },
        ),
      );
      const engine = await t.engine({ workflows: [workflow] });

      const id = await engine.trigger(workflow.slug, {});
      await gate.reached;

      // The first attempt rolled back, and the second has written nothing yet.
      expect((await t.stepOf(id, "flaky")).input).toEqual({ order: 7 });
      gate.release();
      await t.waitForRun(id, "completed");
    });
  });

  it("is not computed again on a replay", async () => {
    let computed = 0;
    const workflow = testWorkflow("input-replay", async (ctx) => {
      await ctx.step("first", async () => "done", {
        input: () => {
          computed += 1;
          return { computed };
        },
      });
      await ctx.sleep("nap", "10ms");
    });
    const engine = await t.engine({ workflows: [workflow] });

    const id = await engine.trigger(workflow.slug, {});

    await t.waitForRun(id, "completed");
    expect(computed).toBe(1);
    expect((await t.stepOf(id, "first")).input).toEqual({ computed: 1 });
  });

  describe("never makes a step fail", () => {
    it("when it cannot be computed", async () => {
      const workflow = testWorkflow("input-throws", (ctx) =>
        ctx.step("only", async () => "done", {
          input: () => {
            throw new Error("No such value");
          },
        }),
      );
      const engine = await t.engine({ workflows: [workflow] });

      const id = await engine.trigger(workflow.slug, {});

      await t.waitForRun(id, "completed");
      expect(await t.stepOf(id, "only")).toMatchObject({
        status: "completed",
        input: { unavailable: "No such value" },
      });
    });

    it("when it cannot be stored", async () => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const workflow = testWorkflow("input-circular", (ctx) =>
        ctx.step("only", async () => "done", { input: () => circular }),
      );
      const engine = await t.engine({ workflows: [workflow] });

      const id = await engine.trigger(workflow.slug, {});

      await t.waitForRun(id, "completed");
      const step = await t.stepOf(id, "only");
      expect(step.status).toBe("completed");
      expect(step.input).toHaveProperty("unavailable");
    });

    it("when it is too large: the journal says how large", async () => {
      const workflow = testWorkflow("input-large", (ctx) =>
        ctx.step("only", async () => "done", { input: () => "x".repeat(2000) }),
      );
      const engine = await t.engine({ workflows: [workflow], maxOutputBytes: 1000 });

      const id = await engine.trigger(workflow.slug, {});

      await t.waitForRun(id, "completed");
      expect(await t.stepOf(id, "only")).toMatchObject({
        status: "completed",
        input: { tooLarge: 2002 },
      });
    });

    it("keeps one at exactly the limit", async () => {
      const value = "x".repeat(998);
      const workflow = testWorkflow("input-limit", (ctx) =>
        ctx.step("only", async () => "done", { input: () => value }),
      );
      const engine = await t.engine({ workflows: [workflow], maxOutputBytes: 1000 });

      const id = await engine.trigger(workflow.slug, {});

      await t.waitForRun(id, "completed");
      expect((await t.stepOf(id, "only")).input).toBe(value);
    });
  });

  it("is not computed in a request: nothing is recorded there", async () => {
    let computed = 0;
    const workflow = testWorkflow("input-sync", (ctx) =>
      ctx.step("only", async () => "done", {
        input: () => {
          computed += 1;
          return {};
        },
      }),
    );
    const engine = await t.engine({ workflows: [], roles: false });

    await expect(engine.runSync(workflow, {})).resolves.toBe("done");

    expect(computed).toBe(0);
  });
});
