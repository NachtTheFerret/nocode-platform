import { createConnection } from "@repo/queue";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { FaultPlan } from "../faults";
import { defineEvent, defineWorkflow } from "../registry";
import { wfWorkflows } from "../tables";
import { testWorkflow } from "../testing/fixtures";
import { testEvent, useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

const signal = testEvent("signal");
const plain = testWorkflow("plain", (ctx) => ctx.step("only", async () => "done"));

describe("what the engine is given", () => {
  const strict = defineWorkflow({
    slug: "strict",
    trigger: { type: "cron" },
    input: z.object({ id: z.int() }),
    run: async (_ctx, input) => input.id,
  });

  it("refuses an input that does not match the schema, and creates no run", async () => {
    const engine = await t.engine({ workflows: [strict], roles: false });

    await expect(engine.trigger("strict", { id: "1" })).rejects.toThrow();

    expect(await t.allRuns()).toHaveLength(0);
  });

  it("refuses a workflow it does not know", async () => {
    const engine = await t.engine({ workflows: [strict], roles: false });

    await expect(engine.trigger("nope", {})).rejects.toThrow("Unknown workflow");
  });

  it("refuses an emission whose payload does not match, or whose event it does not know", async () => {
    const typed = defineEvent("typed", z.object({ id: z.int() }));
    const engine = await t.engine({ workflows: [], events: [typed], roles: false });

    await expect(engine.emit("typed", { id: "1" })).rejects.toThrow();
    await expect(engine.emit("nope", {})).rejects.toThrow("Unknown event");

    expect(await t.occurrencesOf("typed")).toHaveLength(0);
  });

  it("fails a run triggered by an emission its input schema refuses", async () => {
    const event = testEvent("typed");
    const subscriber = defineWorkflow({
      slug: "strict-subscriber",
      trigger: { type: "event", event: "typed" },
      input: z.object({ id: z.int() }),
      run: async (_ctx, input) => input.id,
    });
    const engine = await t.engine({ workflows: [subscriber], events: [event] });

    await engine.emit("typed", { other: true });

    const [run] = await waitUntil("the run to be created", async () => {
      const runs = await t.allRuns();
      return runs.length > 0 && runs;
    });
    expect((await t.waitForRun(run?.id ?? "", "failed")).error).toBeTruthy();
  });

  it("fails a run that waits for an event nobody declared", async () => {
    const workflow = testWorkflow("lost", (ctx) => ctx.waitFor("w", "nope", { timeout: "1s" }));
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(JSON.stringify(run.error)).toContain("Unknown event");
  });

  it("fails a step that calls a step inside it", async () => {
    const workflow = testWorkflow("nested", (ctx) =>
      ctx.step("outer", () => ctx.step("inner", async () => 1)),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(JSON.stringify(run.error)).toContain("inside a step");
  });
});

describe("a run started twice", () => {
  it("is one run with one idempotency key", async () => {
    const engine = await t.engine({ workflows: [plain], roles: false });

    const first = await engine.trigger("plain", {}, { idempotencyKey: "k" });
    const second = await engine.trigger("plain", {}, { idempotencyKey: "k" });

    expect(second).toBe(first);
    expect(await t.allRuns()).toHaveLength(1);
  });
});

describe("an emission from inside a step", () => {
  it("is not sent twice, and leaves the numbers of the next ones alone", async () => {
    const workflow = testWorkflow("emitter", async (ctx) => {
      await ctx.step("announce", async () => {
        await ctx.emit("signal", { n: 1 });
        return 1;
      });
      await ctx.emit("signal", { n: 2 });
      await ctx.step("next", async () => 1);
      return "done";
    });
    const plan = new FaultPlan({ point: "before-checkpoint", stepKey: "announce" });
    const engine = await t.engine({
      workflows: [workflow],
      events: [signal],
      roles: false,
      faults: plan,
    });
    const runId = await engine.trigger(workflow.slug, {});

    // Once before the checkpoint of the step: its function runs again, its emission does not.
    expect(await engine.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);
    // Once after it: the step is not run again, so it does not count its emission again.
    plan.arm({ point: "before-checkpoint", stepKey: "next" });
    expect(await engine.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");

    const payloads = (await t.occurrencesOf("signal")).map((occurrence) => occurrence.payload);
    expect(payloads).toEqual([{ n: 1 }, { n: 2 }]);
  });
});

describe("the value of a step", () => {
  it("is the same the first time as on a replay, for what JSON cannot keep", async () => {
    const seen: unknown[] = [];
    const workflow = testWorkflow("value", async (ctx) => {
      seen.push(await ctx.step("value", async () => ({ map: new Map([[1, 2]]), nan: Number.NaN })));
      await ctx.step("next", async () => 1);
      return "done";
    });
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan({ point: "before-checkpoint", stepKey: "next" }),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");
    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");

    expect(seen).toEqual([
      { map: {}, nan: null },
      { map: {}, nan: null },
    ]);
  });
});

describe("a dependency that fails", () => {
  it("does not fail the run when a write of the engine fails: another execution takes over", async () => {
    let calls = 0;
    const workflow = testWorkflow("plain", (ctx) =>
      ctx.step("only", async () => {
        calls += 1;
        return "done";
      }),
    );
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      faults: new FaultPlan({
        point: "before-checkpoint",
        stepKey: "only",
        action: () => {
          throw new Error("connection terminated");
        },
      }),
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("crashed");
    expect((await t.runOf(runId)).status).toBe("running");

    await t.waitUntilLeaseExpires(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect(calls).toBe(2);
  });

  it("still creates the run while Valkey is down, and stops without waiting for it", async () => {
    // The dispatcher and the catch-up task keep working on Postgres meanwhile.
    const engine = await t.engine({
      workflows: [plain],
      connection: createConnection("redis://localhost:1"),
      roles: { worker: false, dispatcher: true, catchUp: true },
    });

    const runId = await engine.trigger("plain", {});

    expect((await t.runOf(runId)).status).toBe("pending");
    await engine.stop();
  });

  it("stops without waiting for Valkey, even with a worker", async () => {
    const engine = await t.engine({
      workflows: [plain],
      connection: createConnection("redis://localhost:1"),
    });

    await engine.stop();
  });
});

describe("the catalog", () => {
  it("can be synced by several processes at once", async () => {
    const options = { workflows: [plain], events: [signal], roles: false } as const;
    const a = await t.engine(options);
    const b = await t.engine(options);

    await Promise.all([a.sync(), b.sync(), a.sync(), b.sync()]);

    const rows = await t.db.select().from(wfWorkflows);
    expect(rows).toHaveLength(1);
  });

  it("gives the new runs to the highest version, and keeps the code of the older", async () => {
    const version = (number: number) =>
      defineWorkflow({
        slug: "versioned",
        version: number,
        trigger: { type: "event", event: "signal" },
        input: z.unknown(),
        run: async () => number,
      });
    const engine = await t.engine({
      workflows: [version(2), version(1)],
      events: [signal],
      roles: false,
    });
    await engine.emit("signal", {});

    await engine.dispatchOnce();

    const runs = await t.allRuns();
    expect(runs.map((run) => run.version)).toEqual([2]);
    expect(await engine.execute(runs[0]?.id ?? "")).toBe("completed");
    expect((await t.runOf(runs[0]?.id ?? "")).output).toBe(2);
  });

  it("creates no run for a workflow turned off, and refuses to trigger it", async () => {
    const subscriber = testWorkflow("subscriber", async () => "done", {
      type: "event",
      event: "signal",
    });
    const engine = await t.engine({ workflows: [subscriber], events: [signal], roles: false });
    await t.db
      .update(wfWorkflows)
      .set({ enabled: false })
      .where(eq(wfWorkflows.slug, "subscriber"));
    await engine.emit("signal", {});

    expect(await engine.dispatchOnce()).toBe(1);

    expect(await t.allRuns()).toHaveLength(0);
    await expect(engine.trigger("subscriber", {})).rejects.toThrow("disabled");
  });

  it("does not claim a run of a version it has no code for", async () => {
    const known = testWorkflow("plain", async () => "done");
    const older = await t.engine({ workflows: [known], roles: false });
    const runId = await older.trigger("plain", {});
    const elsewhere = await t.engine({
      workflows: [{ ...known, slug: "other" }],
      roles: false,
    });

    expect(await elsewhere.execute(runId)).toBe("not-claimed");
    expect((await t.runOf(runId)).status).toBe("pending");
  });
});
