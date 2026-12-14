import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { defineWorkflow } from "../registry";
import { TestTools } from "../test-tools";
import { testEvent, testWorkflow } from "../testing/fixtures";
import { useHarness, waitUntil } from "../testing/harness";

const t = useHarness();

const ping = testEvent("ping");

/** A worker that stops renewing its lease, as one whose event loop is stuck. */
const ZOMBIE = { heartbeatMs: 3_600_000, roles: false } as const;

function boom(message = "boom") {
  return async (): Promise<never> => {
    throw new Error(message);
  };
}

/** Two steps, the first held at `gate` until the test releases it; what ran, in order. */
function parcel(slug: string, gate: { hold(): Promise<void> }) {
  const ran: string[] = [];
  const undone: string[] = [];
  const workflow = testWorkflow(slug, async (ctx) => {
    await ctx.step(
      "label",
      async () => {
        ran.push("label");
        await gate.hold();
        return "printed";
      },
      {
        undo: async () => {
          undone.push("label");
        },
      },
    );
    return ctx.step("ship", async () => {
      ran.push("ship");
      return "shipped";
    });
  });
  return { ran, undone, workflow };
}

describe("a pause from the admin API", () => {
  it("lets the step in flight finish and be recorded, then stops the run before the next one", async () => {
    const gate = t.gate();
    const { ran, workflow } = parcel("pause", gate);
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    const execution = engine.execute(runId);
    await gate.reached;
    expect(await engine.actions.pause(runId)).toEqual({ status: "paused", stopping: true });
    gate.release();

    expect(await execution).toBe("stopped");
    expect(await t.runOf(runId)).toMatchObject({
      status: "paused",
      leaseOwner: null,
      leaseUntil: null,
      wakeAt: null,
    });
    expect(await t.stepOf(runId, "label")).toMatchObject({
      status: "completed",
      output: "printed",
    });
    expect(ran).toEqual(["label"]);

    expect(await engine.actions.resume(runId)).toEqual({ status: "pending", stopping: false });
    expect(await engine.execute(runId)).toBe("completed");
    expect((await t.runOf(runId)).output).toBe("shipped");
    expect(ran).toEqual(["label", "ship"]);
  });

  it("is taken back before the step in flight finishes: the run goes on, nothing done twice", async () => {
    const gate = t.gate();
    const { ran, workflow } = parcel("changed-mind", gate);
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    const execution = engine.execute(runId);
    await gate.reached;
    await engine.actions.pause(runId);
    expect(await engine.actions.resume(runId)).toEqual({ status: "running", stopping: false });
    gate.release();

    expect(await execution).toBe("completed");
    expect(ran).toEqual(["label", "ship"]);
  });

  it("stops a run that sleeps; resumed, it sleeps again until the same time", async () => {
    const workflow = testWorkflow("nap", async (ctx) => {
      await ctx.sleep("cool_down", "1h");
      return "woke";
    });
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");
    const { wakeAt } = await t.runOf(runId);

    expect(await engine.actions.pause(runId)).toEqual({ status: "paused", stopping: false });
    expect((await t.runOf(runId)).wakeAt).toBeNull();
    // Paused, a wake-up claims nothing.
    expect(await engine.execute(runId)).toBe("not-claimed");

    expect(await engine.actions.resume(runId)).toEqual({ status: "pending", stopping: false });
    expect(await engine.execute(runId)).toBe("suspended");
    expect(await t.runOf(runId)).toMatchObject({ status: "sleeping", wakeAt });
  });

  it("stops a run that waits; resumed, it finds the emission that came during the pause", async () => {
    const workflow = testWorkflow("delivery", (ctx) =>
      ctx.waitFor("delivered", "ping", { timeout: "7d" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [ping], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");

    await engine.actions.pause(runId);
    await engine.emit("ping", { parcel: 7 });
    expect(await engine.dispatchOnce()).toBe(1);
    expect((await t.runOf(runId)).status).toBe("paused");

    await engine.actions.resume(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect((await t.runOf(runId)).output).toEqual({ parcel: 7 });
  });

  it("leaves alone a paused run whose worker died during its step; resumed, the step starts again", async () => {
    const gate = t.gate();
    const { ran, workflow } = parcel("dead-worker", gate);
    const dead = await t.engine({ workflows: [workflow], ...ZOMBIE });
    const other = await t.engine({ workflows: [workflow], roles: false });
    const runId = await dead.trigger(workflow.slug, {});

    const stuck = dead.execute(runId);
    await gate.reached;
    await other.actions.pause(runId);
    await t.waitUntilLeaseExpires(runId);
    // Paused: its lease is not taken over.
    expect(await other.execute(runId)).toBe("not-claimed");
    expect((await t.runOf(runId)).status).toBe("paused");

    expect(await other.actions.resume(runId)).toEqual({ status: "pending", stopping: false });
    const done = other.execute(runId);
    gate.release();
    expect(await done).toBe("completed");
    expect(await stuck).toBe("lease-lost");
    // As after a crash: the step whose result was never recorded ran again.
    expect(ran.filter((step) => step === "label")).toHaveLength(2);
  });
});

describe("a cancellation from the admin API", () => {
  it("lets the step in flight finish, then stops the run for good, undoing nothing", async () => {
    const gate = t.gate();
    const { ran, undone, workflow } = parcel("cancel", gate);
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    const execution = engine.execute(runId);
    await gate.reached;
    expect(await engine.actions.cancel(runId)).toEqual({ status: "cancelled", stopping: true });
    gate.release();

    expect(await execution).toBe("stopped");
    const run = await t.runOf(runId);
    expect(run).toMatchObject({ status: "cancelled", leaseOwner: null, wakeAt: null });
    expect(run.finishedAt).not.toBeNull();
    expect((await t.stepOf(runId, "label")).status).toBe("completed");
    expect(ran).toEqual(["label"]);
    expect(undone).toEqual([]);
    expect(await engine.execute(runId)).toBe("not-claimed");
  });

  it("ends a run that sleeps at once, and changes nothing when asked again", async () => {
    const workflow = testWorkflow("nap", async (ctx) => {
      await ctx.sleep("cool_down", "1h");
    });
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    await engine.execute(runId);

    expect(await engine.actions.cancel(runId)).toEqual({ status: "cancelled", stopping: false });
    const { finishedAt } = await t.runOf(runId);
    expect(await engine.actions.cancel(runId)).toEqual({ status: "cancelled", stopping: false });
    expect((await t.runOf(runId)).finishedAt).toEqual(finishedAt);
    await expect(engine.actions.pause(runId)).rejects.toMatchObject({
      status: 409,
      message: "The run is cancelled: it cannot be paused",
    });
  });
});

describe("a cancellation that meets what stops a run on its own", () => {
  it("undoes nothing when the step in flight fails the run after it", async () => {
    const gate = t.gate();
    const undone: string[] = [];
    const workflow = testWorkflow("cancel-then-fail", async (ctx) => {
      await ctx.step("label", async () => "printed", {
        undo: async () => {
          undone.push("label");
        },
      });
      await ctx.step("charge", async () => {
        await gate.hold();
        throw new Error("card declined");
      });
    });
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    const execution = engine.execute(runId);
    await gate.reached;
    await engine.actions.cancel(runId);
    gate.release();

    expect(await execution).toBe("stopped");
    expect((await t.runOf(runId)).status).toBe("cancelled");
    expect(undone).toEqual([]);
    expect((await t.stepsOf(runId)).map((step) => step.stepKey)).not.toContain("undo:label");
  });

  it("ends as timed out a wait whose delay passed during the pause, the emission after it left", async () => {
    const workflow = testWorkflow("late-delivery", (ctx) =>
      ctx.waitFor("delivered", "ping", { timeout: "300ms" }),
    );
    const engine = await t.engine({ workflows: [workflow], events: [ping], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");

    await engine.actions.pause(runId);
    const { wakeAt: deadline } = await t.stepOf(runId, "delivered");
    await waitUntil("the delay of the wait to pass", () =>
      t.holds(runId, sql`clock_timestamp() > ${deadline}::timestamptz`),
    );
    // Came after the delay: the wait does not take it.
    await engine.emit("ping", { parcel: 7 });
    expect(await engine.dispatchOnce()).toBe(1);
    expect((await t.runOf(runId)).status).toBe("paused");

    await engine.actions.resume(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect((await t.runOf(runId)).output).toBeNull();
    expect((await t.stepOf(runId, "delivered")).matchedOccurrenceId).toBeNull();
  });

  it("lets a run stopped at a breakpoint of the test mode go past it when resumed", async () => {
    const gate = t.gate();
    gate.release();
    const { ran, workflow } = parcel("resume-at-breakpoint", gate);
    const tools = new TestTools();
    tools.setBreakpoints([{ workflow: workflow.slug, step: "ship" }]);
    const engine = await t.engine({ workflows: [workflow], roles: false, testTools: tools });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");
    expect((await t.runOf(runId)).status).toBe("paused");
    expect(ran).toEqual(["label"]);

    expect(await engine.actions.resume(runId)).toEqual({ status: "pending", stopping: false });
    expect(await engine.execute(runId)).toBe("completed");
    expect(await t.runOf(runId)).toMatchObject({ status: "completed", output: "shipped" });
    expect(ran).toEqual(["label", "ship"]);
  });

  it("stays cancelled when its next step has a breakpoint of the test mode", async () => {
    const gate = t.gate();
    const { ran, workflow } = parcel("cancel-before-breakpoint", gate);
    const tools = new TestTools();
    tools.setBreakpoints([{ workflow: workflow.slug, step: "ship" }]);
    const engine = await t.engine({ workflows: [workflow], roles: false, testTools: tools });
    const runId = await engine.trigger(workflow.slug, {});

    const execution = engine.execute(runId);
    await gate.reached;
    await engine.actions.cancel(runId);
    gate.release();

    expect(await execution).toBe("stopped");
    expect(await t.runOf(runId)).toMatchObject({ status: "cancelled", leaseOwner: null });
    await expect(engine.actions.resume(runId)).rejects.toMatchObject({ status: 409 });
    expect(ran).toEqual(["label"]);
  });
});

describe("a pause during the delay before a step is tried again", () => {
  it("keeps that delay once resumed: the step is not tried again before its time", async () => {
    let calls = 0;
    const workflow = testWorkflow("backoff", (ctx) =>
      ctx.step(
        "charge",
        async () => {
          calls += 1;
          throw new Error("rate limited");
        },
        { attempts: 3, backoff: "1h" },
      ),
    );
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("suspended");
    const { wakeAt } = await t.stepOf(runId, "charge");

    await engine.actions.pause(runId);
    await engine.actions.resume(runId);

    expect(await t.runOf(runId)).toMatchObject({ status: "sleeping", wakeAt });
    expect(await engine.execute(runId)).toBe("not-claimed");
    expect(calls).toBe(1);
  });
});

describe("what an action does not apply to", () => {
  it("is refused with why: a run that is over, or not paused, or that did not fail", async () => {
    const workflow = testWorkflow("done", (ctx) => ctx.step("only", async () => 1));
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    await engine.execute(runId);

    await expect(engine.actions.cancel(runId)).rejects.toMatchObject({
      status: 409,
      message: "The run is completed: it cannot be cancelled",
    });
    await expect(engine.actions.pause(runId)).rejects.toMatchObject({
      status: 409,
      message: "The run is completed: it cannot be paused",
    });
    await expect(engine.actions.resume(runId)).rejects.toMatchObject({
      status: 409,
      message: "The run is completed, not paused",
    });
    await expect(engine.actions.retry(runId)).rejects.toMatchObject({
      status: 409,
      message: "The run is completed: only a failed run is retried",
    });
  });

  it("is a 404 for a run of a workflow of another app", async () => {
    const mine = testWorkflow("mine", (ctx) => ctx.step("only", async () => 1));
    const theirs = testWorkflow("theirs", (ctx) => ctx.step("only", async () => 1));
    const engine = await t.engine({ workflows: [mine], roles: false });
    const other = await t.engine({ workflows: [theirs], roles: false });
    const runId = await other.trigger(theirs.slug, {});

    for (const action of ["cancel", "pause", "resume", "retry", "relaunch"] as const) {
      await expect(engine.actions[action](runId)).rejects.toMatchObject({
        status: 404,
        message: "No run of a workflow of this app with this id",
      });
    }
    expect((await t.runOf(runId)).status).toBe("pending");
  });
});

describe("a retry of a failed run", () => {
  it("starts again from its step that failed, with all its attempts; the steps before are not done again", async () => {
    let fails = true;
    const ran: string[] = [];
    const workflow = testWorkflow("charge", async (ctx) => {
      await ctx.step("reserve", async () => {
        ran.push("reserve");
        return 1;
      });
      return ctx.step(
        "charge",
        async () => {
          ran.push("charge");
          if (fails) {
            throw new Error("card declined");
          }
          return "charged";
        },
        { attempts: 1 },
      );
    });
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("failed");

    fails = false;
    expect(await engine.actions.retry(runId)).toEqual({ status: "pending", stopping: false });
    expect(await t.runOf(runId)).toMatchObject({
      status: "pending",
      error: null,
      finishedAt: null,
    });
    expect(await engine.execute(runId)).toBe("completed");

    expect((await t.runOf(runId)).output).toBe("charged");
    expect(ran).toEqual(["reserve", "charge", "charge"]);
    expect(await t.stepOf(runId, "charge")).toMatchObject({ status: "completed", attempts: 1 });
  });

  // « Réessayer » deleted the step it started again: 6 attempts in all read as 3, and the error
  // of the first failure was gone (test of 2026-12-13, J31).
  it("keeps each step it starts again as it was: its attempts, its times and its error (J31)", async () => {
    let fails = 2;
    const workflow = testWorkflow("notify", async (ctx) =>
      ctx.step(
        "notify",
        async () => {
          if (fails > 0) {
            fails -= 1;
            throw new Error(`fetch failed ${fails}`);
          }
          return "sent";
        },
        { attempts: 1 },
      ),
    );
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("failed");
    await engine.actions.retry(runId);
    expect(await engine.execute(runId)).toBe("failed");
    await engine.actions.retry(runId);
    expect(await engine.execute(runId)).toBe("completed");

    const tried = (message: string) => ({
      at: expect.any(String),
      steps: [
        {
          key: "notify",
          attempts: 1,
          startedAt: expect.any(String),
          finishedAt: expect.any(String),
          error: { name: "Error", message },
        },
      ],
    });
    const { retries } = await t.runOf(runId);
    expect(retries).toEqual([tried("fetch failed 1"), tried("fetch failed 0")]);
    expect(Date.parse(retries![0]!.at)).toBeLessThan(Date.parse(retries![1]!.at));
    expect(await t.stepOf(runId, "notify")).toMatchObject({ status: "completed", attempts: 1 });
  });

  it("is refused once the run handled its failure: a catch, a finally or a compensation ran", async () => {
    const caught = testWorkflow("caught", (ctx) =>
      ctx.try("ship", {
        steps: (block) => block.step("send", boom("carrier down")),
        catch: async (block, error) => {
          await block.step("tell", async () => "told");
          throw error;
        },
      }),
    );
    const cleaned = testWorkflow("cleaned", (ctx) =>
      ctx.try("ship", {
        steps: (block) => block.step("send", boom("carrier down")),
        finally: async (block) => {
          await block.step("unlock", async () => "unlocked");
        },
      }),
    );
    const undone = testWorkflow("undone", async (ctx) => {
      await ctx.step("reserve", async () => 1, { undo: async () => undefined });
      await ctx.step("charge", boom("card declined"));
    });
    const engine = await t.engine({ workflows: [caught, cleaned, undone], roles: false });

    for (const workflow of [caught, cleaned, undone]) {
      const runId = await engine.trigger(workflow.slug, {});
      expect(await engine.execute(runId)).toBe("failed");
      await expect(engine.actions.retry(runId)).rejects.toMatchObject({
        status: 409,
        message:
          "The run handled its failure (a catch, a finally or a compensation ran): relaunch it",
      });
      expect((await t.runOf(runId)).status).toBe("failed");
    }
  });

  it("is let through when a catch handled another failure, earlier in the run", async () => {
    let fails = true;
    const workflow = testWorkflow("later", async (ctx) => {
      await ctx.try("ship", {
        steps: (block) => block.step("send", boom("carrier down")),
        catch: (block) => block.step("fallback", async () => "queued"),
      });
      return ctx.step("charge", async () => {
        if (fails) {
          throw new Error("card declined");
        }
        return "charged";
      });
    });
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});
    expect(await engine.execute(runId)).toBe("failed");

    fails = false;
    await engine.actions.retry(runId);
    expect(await engine.execute(runId)).toBe("completed");
  });

  it("is refused for a run of a version this app no longer has the code of", async () => {
    const versioned = (version: number) =>
      defineWorkflow({
        slug: "versioned",
        version,
        trigger: { type: "cron" },
        input: z.unknown(),
        run: (ctx) => ctx.step("fails", boom()),
      });
    const before = versioned(1);
    const after = versioned(2);
    const old = await t.engine({ workflows: [before], roles: false });
    const runId = await old.trigger(before.slug, {});
    expect(await old.execute(runId)).toBe("failed");

    const engine = await t.engine({ workflows: [after], roles: false });
    await expect(engine.actions.retry(runId)).rejects.toMatchObject({
      status: 409,
      message: `This app no longer has the code of version ${before.version} of versioned: relaunch the run`,
    });
  });
});

describe("a relaunch with the same input", () => {
  it("starts a new run of the workflow with the input of the first, which does not change", async () => {
    const workflow = testWorkflow("echo", (ctx, input) => ctx.step("echo", async () => input));
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const input = { order: 7, at: new Date("2026-12-12T10:00:00.000Z") };
    const first = await engine.trigger(workflow.slug, input);
    await engine.execute(first);

    const second = await engine.actions.relaunch(first);
    expect(second).not.toBe(first);
    expect(await engine.execute(second)).toBe("completed");
    expect((await t.runOf(second)).input).toEqual((await t.runOf(first)).input);
    expect((await t.runOf(first)).status).toBe("completed");
  });

  // The new run said « Déclenché par : un appel », nothing tied it to the first (test of
  // 2026-12-13, J38).
  it("keeps the run it relaunches, and a run started otherwise relaunches none (J38)", async () => {
    const workflow = testWorkflow("echo", (ctx, input) => ctx.step("echo", async () => input));
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const first = await engine.trigger(workflow.slug, { order: 7 });
    await engine.execute(first);

    const second = await engine.actions.relaunch(first);
    const third = await engine.actions.relaunch(second);

    expect((await t.runOf(first)).relaunchOf).toBeNull();
    expect((await t.runOf(second)).relaunchOf).toBe(first);
    expect((await t.runOf(third)).relaunchOf).toBe(second);
  });

  it("is refused while the workflow is cut", async () => {
    const workflow = testWorkflow("echo", (ctx) => ctx.step("echo", async () => 1));
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const first = await engine.trigger(workflow.slug, {});
    await engine.actions.setEnabled(workflow.slug, false);

    await expect(engine.actions.relaunch(first)).rejects.toMatchObject({
      status: 409,
      message: "The workflow echo is disabled",
    });
  });

  it("is refused once the workflow runs in the requests of its route", async () => {
    const moved = (version: number, trigger: { type: "cron" } | { type: "http" }) =>
      defineWorkflow({
        slug: "moved",
        version,
        trigger,
        input: z.unknown(),
        run: (ctx) => ctx.step("echo", async () => 1),
      });
    const durable = moved(1, { type: "cron" });
    const old = await t.engine({ workflows: [durable], roles: false });
    const first = await old.trigger(durable.slug, {});
    await old.execute(first);

    // As the app gives it its workflows: the durable version, and the version of its route.
    const engine = await t.engine({
      workflows: [durable, moved(2, { type: "http" })],
      roles: false,
    });

    await expect(engine.actions.relaunch(first)).rejects.toMatchObject({
      status: 409,
      message: "moved now runs in the requests of its route: call the route",
    });
    expect(await t.allRuns()).toHaveLength(1);
  });
});

describe("a workflow cut and let go on again", () => {
  it("takes no run of an emission while cut, even once it takes them again", async () => {
    const workflow = testWorkflow("on-ping", async () => "pong", { type: "event", event: "ping" });
    const engine = await t.engine({ workflows: [workflow], events: [ping], roles: false });

    expect(await engine.actions.setEnabled(workflow.slug, false)).toBe(false);
    await engine.emit("ping", {});
    await engine.dispatchOnce();
    await expect(engine.trigger(workflow.slug, {})).rejects.toThrow(
      "Workflow on-ping is unknown or disabled",
    );
    expect(await t.allRuns()).toEqual([]);

    expect(await engine.actions.setEnabled(workflow.slug, true)).toBe(true);
    await engine.dispatchOnce();
    expect(await t.allRuns()).toEqual([]);
    await engine.emit("ping", {});
    await engine.dispatchOnce();
    expect(await t.allRuns()).toHaveLength(1);
  });

  it("is refused for a workflow of a route, and a workflow of another app", async () => {
    const route = testWorkflow("lookup", async () => 1, { type: "http" });
    const engine = await t.engine({ workflows: [route], roles: false });

    await expect(engine.actions.setEnabled(route.slug, false)).rejects.toMatchObject({
      status: 409,
      message: "lookup runs in the requests of its route, and is not disabled: remove its route",
    });
    await expect(engine.actions.setEnabled("theirs", false)).rejects.toMatchObject({
      status: 404,
      message: "This app runs no workflow theirs",
    });
  });
});
