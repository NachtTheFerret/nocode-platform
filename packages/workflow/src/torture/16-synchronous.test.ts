import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { WorkflowContext } from "../context";
import { WorkflowError } from "../errors";
import { defineWorkflow } from "../registry";
import { recordEffect, testEvent, testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

function boom(message = "boom") {
  return async (): Promise<never> => {
    throw new Error(message);
  };
}

function undoable(ctx: WorkflowContext, undone: string[], name: string) {
  return ctx.step(name, async () => `${name}-output`, {
    undo: async (_undo, output) => {
      undone.push(`${name}:${output}`);
    },
  });
}

async function engineFor(...events: string[]) {
  return t.engine({ workflows: [], events: events.map(testEvent), roles: false });
}

describe("a workflow run in the request", () => {
  it("gives what the workflow returns, and leaves no run in the journal", async () => {
    const engine = await engineFor();
    const workflow = testWorkflow("sum", async (ctx, input) => {
      const a = await ctx.step("a", async () => (input as { a: number }).a);
      const b = await ctx.step("b", async () => 2);
      return a + b;
    });

    expect(await engine.runSync(workflow, { a: 1 })).toBe(3);

    expect(await t.allRuns()).toEqual([]);
  });

  it("refuses an input its schema refuses, before running anything", async () => {
    const engine = await engineFor();
    let ran = false;
    const workflow = defineWorkflow({
      slug: "typed",
      trigger: { type: "http" },
      input: z.object({ n: z.int() }),
      run: async () => {
        ran = true;
      },
    });

    await expect(engine.runSync(workflow, { n: "x" })).rejects.toThrow(z.ZodError);

    expect(ran).toBe(false);
  });

  it("throws the very error of a step, with its status", async () => {
    const engine = await engineFor();
    const workflow = testWorkflow("missing", (ctx) =>
      ctx.step("find", async () => {
        throw new WorkflowError(404, "Unknown product");
      }),
    );

    const error = await engine.runSync(workflow, {}).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(WorkflowError);
    expect(error).toMatchObject({ status: 404, message: "Unknown product" });
  });

  it("makes the attempts of a step, with the same idempotency key", async () => {
    const engine = await engineFor();
    const seen: { key: string; attempt: number }[] = [];
    const workflow = testWorkflow("flaky", (ctx) =>
      ctx.step(
        "call",
        async ({ idempotencyKey, attempt }) => {
          seen.push({ key: idempotencyKey, attempt });
          if (attempt < 3) {
            throw new Error("busy");
          }
          return "done";
        },
        { attempts: 3, backoff: "1ms" },
      ),
    );

    expect(await engine.runSync(workflow, {})).toBe("done");

    expect(seen.map(({ attempt }) => attempt)).toEqual([1, 2, 3]);
    expect(new Set(seen.map(({ key }) => key)).size).toBe(1);
    expect(seen[0]?.key).toContain("call");
  });

  it("gives another idempotency key to another call", async () => {
    const engine = await engineFor();
    const keys: string[] = [];
    const workflow = testWorkflow("twice", (ctx) =>
      ctx.step("call", async ({ idempotencyKey }) => {
        keys.push(idempotencyKey);
      }),
    );

    await engine.runSync(workflow, {});
    await engine.runSync(workflow, {});

    expect(new Set(keys).size).toBe(2);
  });

  it("throws the last error once its attempts are spent", async () => {
    const engine = await engineFor();
    let calls = 0;
    const workflow = testWorkflow("broken", (ctx) =>
      ctx.step(
        "call",
        async () => {
          calls += 1;
          throw new Error(`boom ${calls}`);
        },
        { attempts: 2, backoff: "1ms" },
      ),
    );

    await expect(engine.runSync(workflow, {})).rejects.toThrow("boom 2");
    expect(calls).toBe(2);
  });

  it("does not emit again when a step is retried", async () => {
    const engine = await engineFor("signal");
    const workflow = testWorkflow("flaky", (ctx) =>
      ctx.step(
        "call",
        async ({ attempt }) => {
          await ctx.emit("signal", { n: 1 });
          await ctx.emit("signal", { n: 2 });
          if (attempt < 3) {
            throw new Error("busy");
          }
        },
        { attempts: 3, backoff: "1ms" },
      ),
    );

    await engine.runSync(workflow, {});

    const payloads = (await t.occurrencesOf("signal")).map((occurrence) => occurrence.payload);
    expect(payloads).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("fails a transactional step that swallowed a failed statement", async () => {
    const engine = await engineFor();
    const workflow = testWorkflow("swallow", (ctx) =>
      ctx.step(
        "write",
        async () => {
          await recordEffect(ctx.db, "ledger");
          try {
            await ctx.db.execute(sql`select 1 / 0`);
          } catch {
            // Nothing of the step can commit any more.
          }
          return "done";
        },
        { transactional: true },
      ),
    );

    await expect(engine.runSync(workflow, {})).rejects.toThrow("swallowed a failed statement");

    expect(await t.effectsOf("ledger")).toHaveLength(0);
  });

  it("goes on with the value of a step that may be skipped", async () => {
    const engine = await engineFor();
    const workflow = testWorkflow("skip", (ctx) =>
      ctx.step("mail", boom(), { onFailure: { action: "skip", value: "not sent" } }),
    );

    expect(await engine.runSync(workflow, {})).toBe("not sent");
  });

  it("commits a transactional step with its emissions", async () => {
    const engine = await engineFor("written");
    const workflow = testWorkflow("ledger", (ctx) =>
      ctx.step(
        "write",
        async () => {
          await recordEffect(ctx.db, "ledger");
          await ctx.emit("written", { ok: true });
          return "done";
        },
        { transactional: true },
      ),
    );

    expect(await engine.runSync(workflow, {})).toBe("done");

    expect(await t.effectsOf("ledger")).toHaveLength(1);
    expect(await t.occurrencesOf("written")).toHaveLength(1);
  });

  it("rolls a transactional step back with its emissions", async () => {
    const engine = await engineFor("written");
    const workflow = testWorkflow("ledger", (ctx) =>
      ctx.step(
        "write",
        async () => {
          await recordEffect(ctx.db, "ledger");
          await ctx.emit("written", { ok: true });
          throw new Error("refused");
        },
        { transactional: true },
      ),
    );

    await expect(engine.runSync(workflow, {})).rejects.toThrow("refused");

    expect(await t.effectsOf("ledger")).toHaveLength(0);
    expect(await t.occurrencesOf("written")).toHaveLength(0);
  });

  it("starts the durable workflow that its emission triggers", async () => {
    const reaction = testWorkflow("reaction", (ctx, input) => ctx.step("read", async () => input), {
      type: "event",
      event: "created",
    });
    const engine = await t.engine({ workflows: [reaction], events: [testEvent("created")] });
    const workflow = testWorkflow("create", (ctx) => ctx.emit("created", { id: 7 }));

    await engine.runSync(workflow, {});

    await t.waitForDispatch((await t.occurrencesOf("created"))[0]?.id ?? "");
    const [run] = await t.allRuns();
    expect((await t.waitForRun(run?.id ?? "", "completed")).output).toEqual({ id: 7 });
  });

  it("refuses an event the code does not declare", async () => {
    const engine = await engineFor();
    const workflow = testWorkflow("unknown", (ctx) => ctx.emit("nope", {}));

    await expect(engine.runSync(workflow, {})).rejects.toThrow("Unknown event");
  });

  it.each([
    ["sleep", (ctx: WorkflowContext) => ctx.sleep("rest", "1s")],
    ["waitFor", (ctx: WorkflowContext) => ctx.waitFor("wait", "paid", { timeout: "1s" })],
  ])("refuses %s, which a request cannot wait for", async (name, misuse) => {
    const engine = await engineFor();

    await expect(engine.runSync(testWorkflow("wait", misuse), {})).rejects.toThrow(
      `ctx.${name} needs a durable workflow`,
    );
  });

  it("refuses an id used twice", async () => {
    const engine = await engineFor();
    const workflow = testWorkflow("twice", async (ctx) => {
      await ctx.step("same", async () => 1);
      await ctx.step("same", async () => 2);
    });

    await expect(engine.runSync(workflow, {})).rejects.toThrow("used twice");
  });

  it("refuses a step inside a step", async () => {
    const engine = await engineFor();
    const workflow = testWorkflow("nested", (ctx) =>
      ctx.step("outer", () => ctx.step("inner", async () => 1)),
    );

    await expect(engine.runSync(workflow, {})).rejects.toThrow("inside a step");
  });

  it("separates the keys of a scope", async () => {
    const engine = await engineFor();
    const keys: string[] = [];
    const workflow = testWorkflow("loop", async (ctx) => {
      for (const index of [0, 1]) {
        await ctx.scope(`item[${index}]`).step("send", async ({ idempotencyKey }) => {
          keys.push(idempotencyKey);
        });
      }
    });

    await engine.runSync(workflow, {});

    expect(keys[0]).toContain("item[0].send");
    expect(keys[1]).toContain("item[1].send");
  });
});

describe("the undo of a step, in the request", () => {
  it("runs when the workflow fails, the latest first, and the failure goes on", async () => {
    const engine = await engineFor();
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await undoable(ctx, undone, "first");
      await undoable(ctx, undone, "second");
      await ctx.step("fails", boom());
    });

    await expect(engine.runSync(workflow, {})).rejects.toThrow("boom");

    expect(undone).toEqual(["second:second-output", "first:first-output"]);
  });

  it("does not run when the workflow succeeds", async () => {
    const engine = await engineFor();
    const undone: string[] = [];
    const workflow = testWorkflow("order", (ctx) => undoable(ctx, undone, "first"));

    await engine.runSync(workflow, {});

    expect(undone).toEqual([]);
  });

  it("does not run when the workflow says so", async () => {
    const engine = await engineFor();
    const undone: string[] = [];
    const workflow = defineWorkflow({
      slug: "keep",
      trigger: { type: "http" },
      input: z.unknown(),
      rollbackOnFailure: false,
      run: async (ctx) => {
        await undoable(ctx, undone, "first");
        await ctx.step("fails", boom());
      },
    });

    await expect(engine.runSync(workflow, {})).rejects.toThrow("boom");

    expect(undone).toEqual([]);
  });

  it("goes on with the others when one fails, and keeps the first failure", async () => {
    const engine = await engineFor();
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await undoable(ctx, undone, "first");
      await ctx.step("second", async () => 2, { undo: boom("no refund") });
      await ctx.step("fails", boom("the cause"));
    });

    await expect(engine.runSync(workflow, {})).rejects.toThrow("the cause");

    expect(undone).toEqual(["first:first-output"]);
  });

  it("gets its own steps, under the key of the step", async () => {
    const engine = await engineFor();
    const keys: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await ctx.step("charge", async () => "charged", {
        undo: (undo) =>
          undo.step("refund", async ({ idempotencyKey }) => {
            keys.push(idempotencyKey);
          }),
      });
      await ctx.step("fails", boom());
    });

    await expect(engine.runSync(workflow, {})).rejects.toThrow("boom");

    expect(keys[0]).toContain("undo:charge.refund");
  });

  // A refund undone in turn would leave the customer charged.
  it("never undoes the steps of an undo", async () => {
    const engine = await engineFor();
    const log: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await ctx.step("charge", async () => "charged", {
        undo: (undo) =>
          undo.step(
            "refund",
            async () => {
              log.push("refund");
              return "refunded";
            },
            {
              undo: async () => {
                log.push("charge again");
              },
            },
          ),
      });
      await ctx.step("fails", boom());
    });

    await expect(engine.runSync(workflow, {})).rejects.toThrow("boom");

    expect(log).toEqual(["refund"]);
  });
});

describe("ctx.try, in the request", () => {
  it("hands a failure to catch, then runs finally", async () => {
    const engine = await engineFor();
    const log: string[] = [];
    const workflow = testWorkflow("ship", (ctx) =>
      ctx.try("ship", {
        steps: (block) => block.step("send", boom("carrier down")),
        catch: async (_block, error) => {
          log.push((error as Error).message);
          return "handled";
        },
        finally: async () => {
          log.push("finally");
        },
      }),
    );

    expect(await engine.runSync(workflow, {})).toBe("handled");

    expect(log).toEqual(["carrier down", "finally"]);
  });

  it("lets a failure through without a catch, after finally", async () => {
    const engine = await engineFor();
    let cleaned = 0;
    const workflow = testWorkflow("ship", (ctx) =>
      ctx.try("ship", {
        steps: boom("carrier down"),
        finally: async () => {
          cleaned += 1;
        },
      }),
    );

    await expect(engine.runSync(workflow, {})).rejects.toThrow("carrier down");

    expect(cleaned).toBe(1);
  });

  it("replaces the failure when finally fails", async () => {
    const engine = await engineFor();
    const workflow = testWorkflow("ship", (ctx) =>
      ctx.try("ship", { steps: boom("first"), finally: boom("finally broke") }),
    );

    await expect(engine.runSync(workflow, {})).rejects.toThrow("finally broke");
  });

  it("runs finally before the undos of the workflow", async () => {
    const engine = await engineFor();
    const log: string[] = [];
    const workflow = testWorkflow("ship", (ctx) =>
      ctx.try("ship", {
        steps: async (block) => {
          await undoable(block, log, "paid");
          await block.step("fails", boom());
        },
        finally: async () => {
          log.push("finally");
        },
      }),
    );

    await expect(engine.runSync(workflow, {})).rejects.toThrow("boom");

    expect(log).toEqual(["finally", "paid:paid-output"]);
  });

  it("rolls back the steps of its block, and only them", async () => {
    const engine = await engineFor();
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await undoable(ctx, undone, "before");
      await ctx.try("block", {
        steps: async (block) => {
          await undoable(block, undone, "inside");
          await block.step("fails", boom());
        },
        catch: (block) => block.rollback(),
      });
      return "continued";
    });

    expect(await engine.runSync(workflow, {})).toBe("continued");

    expect(undone).toEqual(["inside:inside-output"]);
  });

  it("rolls back the whole run when asked", async () => {
    const engine = await engineFor();
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await undoable(ctx, undone, "before");
      await ctx.try("block", {
        steps: async (block) => {
          await undoable(block, undone, "inside");
          await block.step("fails", boom());
        },
        catch: (block) => block.rollback({ scope: "run" }),
      });
      return "continued";
    });

    expect(await engine.runSync(workflow, {})).toBe("continued");

    expect(undone).toEqual(["inside:inside-output", "before:before-output"]);
  });

  it("does not undo twice when the workflow fails afterwards", async () => {
    const engine = await engineFor();
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await undoable(ctx, undone, "before");
      await ctx.try("block", {
        steps: async (block) => {
          await undoable(block, undone, "inside");
          await block.step("fails", boom());
        },
        catch: (block) => block.rollback(),
      });
      throw new Error("later");
    });

    await expect(engine.runSync(workflow, {})).rejects.toThrow("later");

    expect(undone).toEqual(["inside:inside-output", "before:before-output"]);
  });

  it.each([
    ["at the top", (ctx: WorkflowContext) => ctx.rollback()],
    [
      "in the steps of a block",
      (ctx: WorkflowContext) => ctx.try("block", { steps: (block) => block.rollback() }),
    ],
    [
      "after a block is over",
      async (ctx: WorkflowContext) => {
        await ctx.try("block", { steps: boom(), catch: async () => undefined });
        await ctx.rollback();
      },
    ],
  ])("refuses a rollback outside a catch: %s", async (_where, misuse) => {
    const engine = await engineFor();

    await expect(engine.runSync(testWorkflow("misuse", misuse), {})).rejects.toThrow("catch");
  });

  it("refuses a rollback inside a step, even in a catch", async () => {
    const engine = await engineFor();
    const workflow = testWorkflow("misuse", (ctx) =>
      ctx.try("block", {
        steps: boom(),
        catch: (block) => block.step("inner", () => block.rollback()),
      }),
    );

    await expect(engine.runSync(workflow, {})).rejects.toThrow("inside a step");
  });
});
