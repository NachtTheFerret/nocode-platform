import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { WorkflowContext } from "../context";
import { WorkflowError } from "../errors";
import { FaultPlan } from "../faults";
import { defineWorkflow } from "../registry";
import { recordEffect } from "../testing/fixtures";
import { useHarness, waitUntil } from "../testing/harness";
import { turnOf } from "../turns";

const t = useHarness();

/** The booking of the test of 2026-12-15 (K19): reads what is taken, decides, then writes. */
const booking = (trigger: "http" | "cron", oneAtATime?: boolean | string) =>
  defineWorkflow({
    slug: "book",
    trigger: { type: trigger },
    input: z.object({ item: z.string() }),
    oneAtATime,
    run: async (ctx, { item }) => {
      const taken = await ctx.step("taken", async () => (await t.effectsOf(item)).length);
      if (taken > 0) {
        throw new WorkflowError(409, "Already booked");
      }
      await ctx.step("book", () => recordEffect(ctx.db, item));
      return "booked";
    },
  });

/** Runs that nap between two steps, one at a time for each item. */
const napping = (name = "nap") =>
  defineWorkflow({
    slug: name,
    trigger: { type: "cron" },
    input: z.object({ item: z.string(), fail: z.boolean().optional() }),
    oneAtATime: "item",
    run: async (ctx, { item, fail }) => {
      await ctx.step("before", () => recordEffect(ctx.db, `${item}: before`));
      await ctx.sleep("nap", "300ms");
      await ctx.step("after", async () => {
        if (fail) {
          throw new Error("boom");
        }
        await recordEffect(ctx.db, `${item}: after`);
      });
    },
  });

async function turns() {
  return (await t.db.execute<{ slug: string }>(sql`select slug from wf.turns`)).rows;
}

/** A connection to Valkey that is up: the catch-up sends its wake-ups through it. */
async function connected() {
  const connection = t.redis.duplicate();
  await waitUntil("Valkey", async () => connection.status === "ready");
  return connection;
}

const held = (runId: string) => ({ status: "pending", wakeAt: null, turnKey: '"van"', id: runId });

describe("the line of a run", () => {
  const lineOf = (oneAtATime: boolean | string | undefined, input: unknown) =>
    turnOf({ ...booking("cron", oneAtATime) }, input)?.value;

  it("is the value of a field of the input, however deep, or the whole workflow", () => {
    expect(lineOf(undefined, { item: "van" })).toBeUndefined();
    expect(lineOf(false, { item: "van" })).toBeUndefined();
    expect(lineOf(true, { item: "van" })).toBe("");
    expect(lineOf("item", { item: "van" })).toBe('"van"');
    expect(lineOf("order.id", { order: { id: 4 } })).toBe("4");
    // A number is not the text of it.
    expect(lineOf("item", { item: "4" })).toBe('"4"');
    expect(lineOf("at", { at: new Date(0) })).toBe(lineOf("at", { at: new Date(0) }));
  });

  it("is the same for every input without the value, and short for a long one", () => {
    expect(lineOf("item", {})).toBe("null");
    expect(lineOf("item", { item: null })).toBe("null");
    expect(lineOf("order.id", { order: "none" })).toBe("null");
    expect(lineOf("constructor", {})).toBe("null");
    const long = lineOf("item", { item: "x".repeat(10_000) });
    expect(long).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(lineOf("item", { item: "y".repeat(10_000) })).not.toBe(long);
  });
});

describe("durable runs, one at a time", () => {
  it("wait for the one before to be over, its sleep included; those of another value do not", async () => {
    const engine = await t.engine({ workflows: [napping()], roles: false });
    const first = await engine.trigger("nap", { item: "van" });
    const second = await engine.trigger("nap", { item: "van" });
    const other = await engine.trigger("nap", { item: "bike" });

    expect(await engine.execute(first)).toBe("suspended");
    expect(await engine.execute(second)).toBe("not-its-turn");
    expect(await engine.execute(other)).toBe("suspended");
    // It did nothing, and is not due: the catch-up does not ask it again.
    expect(await t.runOf(second)).toMatchObject(held(second));
    expect(await t.stepsOf(second)).toEqual([]);
    await t.waitUntilDue(first);
    expect(await engine.execute(second)).toBe("not-claimed");

    expect(await engine.execute(first)).toBe("completed");
    // Due at once, without the catch-up.
    expect((await t.runOf(second)).wakeAt).not.toBeNull();
    expect(await engine.execute(second)).toBe("suspended");
    await t.waitUntilDue(second);
    expect(await engine.execute(second)).toBe("completed");
  });

  it("let one booking through, whatever the workers and the wake-ups", async () => {
    const workflow = booking("cron", "item");
    const engines = await Promise.all([1, 2, 3].map(() => t.engine({ workflows: [workflow] })));
    const runs = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        engines[index % engines.length]!.trigger("book", { item: "van" }),
      ),
    );
    await waitUntil("the runs to be over", async () =>
      (await t.allRuns()).every((run) => run.status === "completed" || run.status === "failed"),
    );
    expect(runs).toHaveLength(12);
    expect((await t.allRuns()).filter((run) => run.status === "completed")).toHaveLength(1);
    expect(await t.effectsOf("van")).toHaveLength(1);
  });

  it("go in the order they were created, whichever asks first", async () => {
    const engine = await t.engine({ workflows: [napping()], roles: false });
    const first = await engine.trigger("nap", { item: "van" });
    const second = await engine.trigger("nap", { item: "van" });
    const third = await engine.trigger("nap", { item: "van" });
    expect(await engine.execute(first)).toBe("suspended");
    expect(await engine.execute(third)).toBe("not-its-turn");
    expect(await engine.execute(second)).toBe("not-its-turn");
    await t.waitUntilDue(first);
    expect(await engine.execute(first)).toBe("completed");

    expect((await t.runOf(third)).wakeAt).toBeNull();
    // One that comes as the turn is free does not go before those that wait.
    const late = await engine.trigger("nap", { item: "van" });
    expect(await engine.execute(late)).toBe("not-its-turn");
    expect(await engine.execute(second)).toBe("suspended");
  });

  it("keep their turn when their worker dies, and go on with it", async () => {
    const workflow = napping();
    const faults = new FaultPlan({ point: "before-checkpoint", stepKey: "before" });
    const dying = await t.engine({ workflows: [workflow], roles: false, faults });
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      connection: await connected(),
    });
    const first = await dying.trigger("nap", { item: "van" });
    const second = await dying.trigger("nap", { item: "van" });
    expect(await dying.execute(first)).toBe("crashed");
    expect(await engine.execute(second)).toBe("not-its-turn");

    await t.waitUntilLeaseExpires(first);
    await engine.catchUpOnce();
    expect((await t.runOf(second)).wakeAt).toBeNull();
    expect(await engine.execute(first)).toBe("suspended");
  });

  it("give their turn when they are cancelled, once their step in flight is over", async () => {
    const gate = t.gate();
    const workflow = defineWorkflow({
      slug: "slow",
      trigger: { type: "cron" },
      input: z.unknown(),
      oneAtATime: true,
      run: async (ctx: WorkflowContext) => {
        await ctx.step("one", () => gate.hold());
        await ctx.step("two", async () => 2);
      },
    });
    const engine = await t.engine({
      workflows: [workflow],
      roles: false,
      connection: await connected(),
    });
    const first = await engine.trigger("slow", {});
    const second = await engine.trigger("slow", {});
    const execution = engine.execute(first);
    await gate.reached;
    expect(await engine.actions.cancel(first)).toEqual({ status: "cancelled", stopping: true });
    expect(await engine.execute(second)).toBe("not-its-turn");
    await engine.catchUpOnce();
    expect((await t.runOf(second)).wakeAt).toBeNull();

    gate.release();
    expect(await execution).toBe("stopped");
    // Nobody woke the next: the catch-up does.
    await engine.catchUpOnce();
    expect((await t.runOf(second)).wakeAt).not.toBeNull();
    expect(await engine.execute(second)).toBe("completed");
  });

  it("wait for their turn again when a failed one is retried, or a waiting one resumed", async () => {
    const engine = await t.engine({ workflows: [napping()], roles: false });
    const failed = await engine.trigger("nap", { item: "van", fail: true });
    expect(await engine.execute(failed)).toBe("suspended");
    await t.waitUntilDue(failed);
    expect(await engine.execute(failed)).toBe("failed");
    const next = await engine.trigger("nap", { item: "van" });
    expect(await engine.execute(next)).toBe("suspended");

    await engine.actions.retry(failed);
    expect(await engine.execute(failed)).toBe("not-its-turn");
    await engine.actions.pause(failed);
    await engine.actions.resume(failed);
    expect(await engine.execute(failed)).toBe("not-its-turn");
    await t.waitUntilDue(next);
    expect(await engine.execute(next)).toBe("completed");
    expect(await engine.execute(failed)).toBe("failed");
  });
});

describe("requests, one at a time", () => {
  it("let one booking of twenty through, the others refused by the workflow (K19)", async () => {
    const engines = await Promise.all([1, 2].map(() => t.engine({ workflows: [], roles: false })));
    const answers = await Promise.allSettled(
      Array.from({ length: 20 }, (_, index) =>
        engines[index % 2]!.runSync(booking("http", "item"), { item: "van" }),
      ),
    );
    expect(answers.filter((answer) => answer.status === "fulfilled")).toHaveLength(1);
    for (const answer of answers) {
      if (answer.status === "rejected") {
        expect(answer.reason).toMatchObject({ status: 409, message: "Already booked" });
      }
    }
    expect(await t.effectsOf("van")).toHaveLength(1);
    // Nothing stays behind them.
    expect(await turns()).toEqual([]);
  });

  /** A workflow whose step waits at a gate, one at a time for each item. */
  function gated(gate: { hold(): Promise<void> }, undone: string[] = []) {
    return defineWorkflow({
      slug: "gated",
      trigger: { type: "http" },
      input: z.object({ item: z.string(), through: z.boolean().optional() }),
      oneAtATime: "item",
      run: async (ctx, { through }) => {
        await ctx.step("one", () => (through ? Promise.resolve() : gate.hold()), {
          undo: async () => {
            undone.push("one");
          },
        });
        return ctx.step("two", async () => "done");
      },
    });
  }

  it("go together for two values, and one after the other for one", async () => {
    const gate = t.gate();
    const engine = await t.engine({ workflows: [], roles: false });
    const workflow = gated(gate);
    const first = engine.runSync(workflow, { item: "van" });
    await gate.reached;
    expect(await engine.runSync(workflow, { item: "bike", through: true })).toBe("done");
    let over = false;
    const second = engine.runSync(workflow, { item: "van", through: true }).then(() => {
      over = true;
    });
    await engine.runSync(workflow, { item: "bike", through: true });
    expect(over).toBe(false);
    gate.release();
    await Promise.all([first, second]);
  });

  it("refuse with a 409 when their turn does not come in time, and let the next one go", async () => {
    const gate = t.gate();
    const workflow = gated(gate);
    const times = { workflows: [], roles: false, leaseMs: 600 } as const;
    const [engine, another] = await Promise.all([t.engine(times), t.engine(times)]);
    const first = engine.runSync(workflow, { item: "van" });
    await gate.reached;
    // In the same process, and in another one. The first keeps its turn: it renews it.
    const refused = await Promise.allSettled(
      [engine, another].map((other) => other.runSync(workflow, { item: "van", through: true })),
    );
    for (const answer of refused) {
      expect(answer).toMatchObject({
        status: "rejected",
        reason: {
          status: 409,
          message: "Une autre demande est déjà en cours : réessayez dans un instant.",
        },
      });
    }
    gate.release();
    expect(await first).toBe("done");
    expect(await another.runSync(workflow, { item: "van", through: true })).toBe("done");
  });

  it("take the turn of a process that died once its time is over", async () => {
    const engine = await t.engine({ workflows: [], roles: false });
    await t.db.execute(sql`
      insert into wf.turns (slug, value, holder, until)
      values ('gated', '"van"', uuidv7(), clock_timestamp() + interval '300 milliseconds')
    `);
    expect(await engine.runSync(gated(t.gate()), { item: "van", through: true })).toBe("done");
  });

  it("stop before their next step once their turn is lost, and undo what they did", async () => {
    const gate = t.gate();
    const undone: string[] = [];
    const engine = await t.engine({ workflows: [], roles: false, leaseMs: 600 });
    const call = engine.runSync(gated(gate, undone), { item: "van" });
    await gate.reached;
    // As a database restored, or a process stuck for longer than its turn: another took it.
    await t.db.execute(
      sql`update wf.turns set holder = uuidv7(), until = clock_timestamp() + interval '1 minute'`,
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    gate.release();
    await expect(call).rejects.toThrow(/turn of this request in gated was lost/);
    expect(undone).toEqual(["one"]);
    // The turn is another's: it does not give it back.
    expect(await turns()).toHaveLength(1);
  });

  it("wait for the durable runs of the same workflow, as it was before its route", async () => {
    const durable = await t.engine({ workflows: [napping("book")], roles: false });
    const runId = await durable.trigger("book", { item: "van" });
    expect(await durable.execute(runId)).toBe("suspended");
    const engine = await t.engine({ workflows: [], roles: false, leaseMs: 100 });
    await expect(engine.runSync(booking("http", "item"), { item: "van" })).rejects.toMatchObject({
      status: 409,
    });
    await t.waitUntilDue(runId);
    expect(await durable.execute(runId)).toBe("completed");
    expect(await engine.runSync(booking("http", "item"), { item: "van" })).toBe("booked");
  });
});
