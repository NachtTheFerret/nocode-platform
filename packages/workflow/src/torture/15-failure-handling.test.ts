import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { WorkflowContext } from "../context";
import { WorkflowError } from "../errors";
import { FaultPlan, type FaultRule } from "../faults";
import { defineWorkflow } from "../registry";
import { recordEffect, testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

const t = useHarness();

function boom(message = "boom") {
  return async (): Promise<never> => {
    throw new Error(message);
  };
}

/** A step whose undo writes down its name and the output it was given. */
function undoable(ctx: WorkflowContext, undone: string[], name: string) {
  return ctx.step(name, async () => `${name}-output`, {
    undo: async (_undo, output) => {
      undone.push(`${name}:${output}`);
    },
  });
}

/** A step whose undo is a step of its own. */
function refundable(ctx: WorkflowContext, refunds: Record<string, number>, name: string) {
  return ctx.step(name, async () => name, {
    undo: (undo) =>
      undo.step("refund", async () => {
        refunds[name] = (refunds[name] ?? 0) + 1;
        return "refunded";
      }),
  });
}

describe("the undo of a step", () => {
  it("runs when the run fails, the latest step first, with the output of the step", async () => {
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await undoable(ctx, undone, "first");
      await undoable(ctx, undone, "second");
      await ctx.step("fails", boom());
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(undone).toEqual(["second:second-output", "first:first-output"]);
    expect(run.error).toMatchObject({ message: "boom" });
    expect((await t.stepOf(run.id, "undo:second")).status).toBe("completed");
  });

  it("is optional: a run that fails undoes nothing without it", async () => {
    const workflow = testWorkflow("plain", async (ctx) => {
      await ctx.step("first", async () => 1);
      await ctx.step("fails", boom());
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect((await t.stepsOf(run.id)).map((step) => step.stepKey).toSorted()).toEqual([
      "fails",
      "first",
    ]);
  });

  it("does not run for the step that failed", async () => {
    const undone: string[] = [];
    const workflow = testWorkflow("failing", (ctx) =>
      ctx.step("fails", boom(), {
        undo: async () => {
          undone.push("fails");
        },
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(undone).toEqual([]);
  });

  it("does not run when a crash interrupts the run, which resumes", async () => {
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await undoable(ctx, undone, "first");
      await undoable(ctx, undone, "second");
      return "done";
    });
    const plan = new FaultPlan({ point: "before-checkpoint", stepKey: "second" });
    const engine = await t.engine({ workflows: [workflow], faults: plan });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(run.output).toBe("done");
    expect(plan.fired).toHaveLength(1);
    expect(undone).toEqual([]);
  });

  it("goes on with the others when one fails, and shows it in the journal", async () => {
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await undoable(ctx, undone, "first");
      await ctx.step("second", async () => 2, { undo: boom("no refund") });
      await ctx.step("fails", boom());
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(undone).toEqual(["first:first-output"]);
    expect(run.error).toMatchObject({ message: "boom" });
    const failed = await t.stepOf(run.id, "undo:second");
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatchObject({ message: "no refund" });
  });

  it("has the attempts of its own steps, and pauses the run between them", async () => {
    let refunds = 0;
    const workflow = testWorkflow("order", async (ctx) => {
      await ctx.step("charge", async () => "charged", {
        undo: (undo) =>
          undo.step(
            "refund",
            async () => {
              refunds += 1;
              if (refunds === 1) {
                throw new Error("busy");
              }
              return "refunded";
            },
            { attempts: 2, backoff: "10ms" },
          ),
      });
      await ctx.step("fails", boom());
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(refunds).toBe(2);
    expect((await t.stepOf(run.id, "undo:charge.refund")).attempts).toBe(2);
    expect((await t.stepOf(run.id, "undo:charge")).status).toBe("completed");
    expect(run.error).toMatchObject({ message: "boom" });
  });

  it("is not done twice when a crash comes in the middle of a rollback", async () => {
    const refunds: Record<string, number> = {};
    const workflow = testWorkflow("order", async (ctx) => {
      await refundable(ctx, refunds, "first");
      await refundable(ctx, refunds, "second");
      await ctx.step("fails", boom());
    });
    const plan = new FaultPlan({ point: "after-checkpoint", stepKey: "undo:second.refund" });
    const engine = await t.engine({ workflows: [workflow], faults: plan });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(plan.fired).toHaveLength(1);
    expect(refunds).toEqual({ first: 1, second: 1 });
  });

  // A refund undone in turn would leave the customer charged.
  it.each<[string, FaultRule[]]>([
    ["without a crash", []],
    [
      "after a crash in the middle of the rollback",
      [{ point: "after-checkpoint", stepKey: "undo:charge.refund" }],
    ],
  ])("never undoes the steps of an undo: %s", async (_when, rules) => {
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
    const plan = new FaultPlan(...rules);
    const engine = await t.engine({ workflows: [workflow], faults: plan });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(plan.fired).toHaveLength(rules.length);
    expect(log).toEqual(["refund"]);
    expect((await t.stepOf(run.id, "undo:charge")).status).toBe("completed");
    expect((await t.stepsOf(run.id)).map((step) => step.stepKey)).not.toContain(
      "undo:undo:charge.refund",
    );
  });

  it("does not run when the workflow says so", async () => {
    const undone: string[] = [];
    const workflow = defineWorkflow({
      slug: "keep",
      trigger: { type: "cron" },
      input: z.unknown(),
      rollbackOnFailure: false,
      run: async (ctx) => {
        await undoable(ctx, undone, "first");
        await ctx.step("fails", boom());
      },
    });
    const engine = await t.engine({ workflows: [workflow] });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(undone).toEqual([]);
  });
});

describe("ctx.try", () => {
  it("gives what the steps return when nothing fails, without running catch", async () => {
    let caught = 0;
    const workflow = testWorkflow("ship", (ctx) =>
      ctx.try("ship", {
        steps: (block) => block.step("send", async () => "sent"),
        catch: async () => {
          caught += 1;
          return "caught";
        },
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(run.output).toBe("sent");
    expect(caught).toBe(0);
  });

  it("hands a failure to catch, and the run goes on with what catch returns", async () => {
    const seen: string[] = [];
    const workflow = testWorkflow("ship", async (ctx) => {
      const sent = await ctx.try("ship", {
        steps: async (block) => {
          await block.step("send", boom("carrier down"));
          return "sent";
        },
        catch: (block, error) => {
          seen.push((error as Error).message);
          return block.step("fallback", async () => "queued");
        },
      });
      return ctx.step("after", async () => `then ${sent}`);
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(run.output).toBe("then queued");
    expect(seen).toEqual(["carrier down"]);
    expect((await t.stepOf(run.id, "ship.try.send")).status).toBe("failed");
    expect((await t.stepOf(run.id, "ship.catch.fallback")).status).toBe("completed");
  });

  it("hands catch a refusal with its status, as in a request, on a replay too", async () => {
    const seen: unknown[] = [];
    const workflow = testWorkflow("find", async (ctx) => {
      await ctx.try("find", {
        steps: (block) =>
          block.step("product", async () => {
            throw new WorkflowError(404, "Unknown product");
          }),
        catch: async (_block, error) => {
          seen.push(error);
        },
      });
      return ctx.step("after", async () => "done");
    });
    const plan = new FaultPlan({ point: "after-checkpoint", stepKey: "after" });
    const engine = await t.engine({ workflows: [workflow], faults: plan });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(plan.fired).toHaveLength(1);
    expect(seen).toHaveLength(2);
    for (const error of seen) {
      expect(error).toBeInstanceOf(WorkflowError);
      expect(error).toMatchObject({ status: 404, message: "Unknown product" });
    }
  });

  it("undoes nothing by itself when catch handles the failure", async () => {
    const undone: string[] = [];
    const workflow = testWorkflow("ship", (ctx) =>
      ctx.try("ship", {
        steps: async (block) => {
          await undoable(block, undone, "paid");
          await block.step("send", boom());
          return "sent";
        },
        catch: async () => "handled",
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(run.output).toBe("handled");
    expect(undone).toEqual([]);
  });

  it("lets a failure through without a catch", async () => {
    const workflow = testWorkflow("ship", (ctx) =>
      ctx.try("ship", { steps: (block) => block.step("send", boom("carrier down")) }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({ message: "carrier down" });
  });

  it("fails the run with the error of a catch that fails", async () => {
    const workflow = testWorkflow("ship", (ctx) =>
      ctx.try("ship", {
        steps: (block) => block.step("send", boom("carrier down")),
        catch: boom("no fallback"),
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({ message: "no fallback" });
  });

  it("refuses an id used twice in a run", async () => {
    const workflow = testWorkflow("twice", async (ctx) => {
      await ctx.try("same", { steps: async () => 1 });
      await ctx.try("same", { steps: async () => 2 });
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect((run.error as { message: string }).message).toContain("used twice");
  });

  it("cannot be called inside a step", async () => {
    const workflow = testWorkflow("nested", (ctx) =>
      ctx.step("outer", () => ctx.try("inner", { steps: async () => 1 })),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect((run.error as { message: string }).message).toContain("inside a step");
  });
});

describe("the finally of ctx.try", () => {
  it("runs after the steps when they succeed", async () => {
    const log: string[] = [];
    const workflow = testWorkflow("job", (ctx) =>
      ctx.try("job", {
        steps: async () => {
          log.push("steps");
          return "value";
        },
        finally: async () => {
          log.push("finally");
        },
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(run.output).toBe("value");
    expect(log).toEqual(["steps", "finally"]);
  });

  it("runs after catch", async () => {
    const log: string[] = [];
    const workflow = testWorkflow("job", (ctx) =>
      ctx.try("job", {
        steps: boom(),
        catch: async () => {
          log.push("catch");
          return "handled";
        },
        finally: async () => {
          log.push("finally");
        },
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(run.output).toBe("handled");
    expect(log).toEqual(["catch", "finally"]);
  });

  it("runs when nothing catches the failure, which goes on", async () => {
    let cleaned = 0;
    const workflow = testWorkflow("job", (ctx) =>
      ctx.try("job", {
        steps: boom(),
        finally: async () => {
          cleaned += 1;
        },
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({ message: "boom" });
    expect(cleaned).toBe(1);
  });

  it("does not run when the run pauses inside the block", async () => {
    let cleaned = 0;
    const workflow = testWorkflow("job", (ctx) =>
      ctx.try("job", {
        steps: (block) => block.sleep("rest", "30ms"),
        finally: async () => {
          cleaned += 1;
        },
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(cleaned).toBe(1);
  });

  it("does not run when the workflow catches the pause itself", async () => {
    let cleaned = 0;
    const workflow = testWorkflow("job", (ctx) =>
      ctx.try("job", {
        steps: async (block) => {
          try {
            await block.sleep("rest", "30ms");
          } catch {
            // A workflow may catch everything: the pause must still be a pause.
          }
        },
        finally: async () => {
          cleaned += 1;
        },
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(cleaned).toBe(1);
  });

  it("does not run when a crash interrupts the block", async () => {
    let cleaned = 0;
    const workflow = testWorkflow("job", (ctx) =>
      ctx.try("job", {
        steps: (block) => block.step("work", async () => 1),
        finally: async () => {
          cleaned += 1;
        },
      }),
    );
    const plan = new FaultPlan({ point: "before-checkpoint", stepKey: "job.try.work" });
    const engine = await t.engine({ workflows: [workflow], faults: plan });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(plan.fired).toHaveLength(1);
    expect(cleaned).toBe(1);
  });

  it("replaces the failure with its own when it fails", async () => {
    const workflow = testWorkflow("job", (ctx) =>
      ctx.try("job", { steps: boom("first"), finally: boom("finally broke") }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({ message: "finally broke" });
  });

  it("runs before the rollback of the run", async () => {
    const log: string[] = [];
    const workflow = testWorkflow("job", (ctx) =>
      ctx.try("job", {
        steps: async (block) => {
          await undoable(block, log, "paid");
          await block.step("fails", boom());
        },
        finally: async () => {
          log.push("finally");
        },
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(log).toEqual(["finally", "paid:paid-output"]);
  });

  it("does not run again what catch and finally have done, on a replay", async () => {
    const calls = { fallback: 0, clean: 0 };
    const workflow = testWorkflow("job", (ctx) =>
      ctx.try("job", {
        steps: (block) => block.step("work", boom()),
        catch: (block) =>
          block.step("fallback", async () => {
            calls.fallback += 1;
            return "handled";
          }),
        finally: (block) =>
          block.step("clean", async () => {
            calls.clean += 1;
            return "clean";
          }),
      }),
    );
    const plan = new FaultPlan({ point: "after-checkpoint", stepKey: "job.finally.clean" });
    const engine = await t.engine({ workflows: [workflow], faults: plan });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(plan.fired).toHaveLength(1);
    expect(run.output).toBe("handled");
    expect(calls).toEqual({ fallback: 1, clean: 1 });
  });
});

describe("ctx.rollback", () => {
  it("undoes the steps of its block, and not those before it", async () => {
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await undoable(ctx, undone, "before");
      await ctx.try("block", {
        steps: async (block) => {
          await undoable(block, undone, "one");
          await undoable(block, undone, "two");
          await block.step("fails", boom());
        },
        catch: (block) => block.rollback(),
      });
      return "continued";
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(run.output).toBe("continued");
    expect(undone).toEqual(["two:two-output", "one:one-output"]);
    expect((await t.stepOf(run.id, "undo:block.try.two")).status).toBe("completed");
  });

  it("undoes the whole run when asked", async () => {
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
    });
    const engine = await t.engine({ workflows: [workflow] });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(undone).toEqual(["inside:inside-output", "before:before-output"]);
  });

  it("undoes the blocks nested in its own", async () => {
    const undone: string[] = [];
    const workflow = testWorkflow("order", (ctx) =>
      ctx.try("outer", {
        steps: async (block) => {
          await block.try("inner", { steps: (inner) => undoable(inner, undone, "nested") });
          await block.step("fails", boom());
        },
        catch: (block) => block.rollback(),
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(undone).toEqual(["nested:nested-output"]);
  });

  it("does not undo twice when the run fails afterwards", async () => {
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
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({ message: "later" });
    expect(undone).toEqual(["inside:inside-output", "before:before-output"]);
  });

  it("does not undo twice on a replay", async () => {
    const undone: string[] = [];
    const workflow = testWorkflow("order", async (ctx) => {
      await ctx.try("block", {
        steps: async (block) => {
          await undoable(block, undone, "inside");
          await block.step("fails", boom());
        },
        catch: (block) => block.rollback(),
      });
      return ctx.step("after", async () => "done");
    });
    const plan = new FaultPlan({ point: "after-checkpoint", stepKey: "after" });
    const engine = await t.engine({ workflows: [workflow], faults: plan });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(plan.fired).toHaveLength(1);
    expect(run.output).toBe("done");
    expect(undone).toEqual(["inside:inside-output"]);
  });

  it.each([
    ["at the top of the workflow", (ctx: WorkflowContext) => ctx.rollback()],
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
  ])("is refused outside a catch: %s", async (_where, misuse) => {
    const workflow = testWorkflow("misuse", misuse);
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect((run.error as { message: string }).message).toContain("catch");
  });

  it("is refused inside a step, even in a catch", async () => {
    const workflow = testWorkflow("misuse", (ctx) =>
      ctx.try("block", {
        steps: boom(),
        catch: (block) => block.step("inner", () => block.rollback()),
      }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect((run.error as { message: string }).message).toContain("inside a step");
  });
});

describe("a step that may be skipped", () => {
  it("continues with its value once it has failed, and says so in the journal", async () => {
    const workflow = testWorkflow("notify", async (ctx) => {
      const sent = await ctx.step("mail", boom("smtp down"), {
        onFailure: { action: "skip", value: "not sent" },
      });
      return ctx.step("after", async () => `then ${sent}`);
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(run.output).toBe("then not sent");
    const mail = await t.stepOf(run.id, "mail");
    expect(mail.status).toBe("skipped");
    expect(mail.output).toBe("not sent");
    expect(mail.error).toMatchObject({ message: "smtp down" });
    expect(mail.finishedAt).toBeInstanceOf(Date);
  });

  it("is only skipped after its attempts", async () => {
    let calls = 0;
    const workflow = testWorkflow("notify", (ctx) =>
      ctx.step(
        "mail",
        async () => {
          calls += 1;
          throw new Error("smtp down");
        },
        { attempts: 2, backoff: "10ms", onFailure: { action: "skip", value: null } },
      ),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(calls).toBe(2);
    expect((await t.stepOf(run.id, "mail")).attempts).toBe(2);
  });

  it("is not run again on a replay, and gives the same value", async () => {
    let calls = 0;
    const workflow = testWorkflow("notify", async (ctx) => {
      const sent = await ctx.step(
        "mail",
        async () => {
          calls += 1;
          throw new Error("smtp down");
        },
        { onFailure: { action: "skip", value: new Date("2026-01-02T00:00:00.000Z") } },
      );
      await ctx.step("after", async () => 1);
      return sent;
    });
    const plan = new FaultPlan({ point: "after-checkpoint", stepKey: "after" });
    const engine = await t.engine({ workflows: [workflow], faults: plan });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(plan.fired).toHaveLength(1);
    expect(calls).toBe(1);
    expect(run.output).toEqual({ $wf: "date", value: "2026-01-02T00:00:00.000Z" });
  });

  it("is not undone: it did nothing", async () => {
    const undone: string[] = [];
    const workflow = testWorkflow("notify", async (ctx) => {
      await ctx.step("mail", boom(), {
        onFailure: { action: "skip", value: null },
        undo: async () => {
          undone.push("mail");
        },
      });
      await ctx.step("fails", boom("later"));
    });
    const engine = await t.engine({ workflows: [workflow] });

    await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(undone).toEqual([]);
  });

  it("leaves nothing of a transactional step", async () => {
    const workflow = testWorkflow("ledger", (ctx) =>
      ctx.step(
        "write",
        async () => {
          await recordEffect(ctx.db, "ledger");
          throw new Error("refused");
        },
        { transactional: true, onFailure: { action: "skip", value: "skipped" } },
      ),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "completed");

    expect(run.output).toBe("skipped");
    expect(await t.effectsOf("ledger")).toHaveLength(0);
  });

  it("fails the run when its value cannot be stored", async () => {
    const workflow = testWorkflow("notify", (ctx) =>
      ctx.step("mail", boom(), { onFailure: { action: "skip", value: "nul\0" } }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect((run.error as { message: string }).message).toContain("jsonb cannot store");
  });

  it("fails the run when its value is over the limit of an output", async () => {
    const workflow = testWorkflow("notify", (ctx) =>
      ctx.step("mail", boom(), { onFailure: { action: "skip", value: "far too long a value" } }),
    );
    const engine = await t.engine({ workflows: [workflow], maxOutputBytes: 8 });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect((run.error as { message: string }).message).toContain("over the limit");
  });

  it("stops the run when told to fail, as without the option", async () => {
    const workflow = testWorkflow("notify", (ctx) =>
      ctx.step("mail", boom("smtp down"), { onFailure: { action: "fail" } }),
    );
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({ message: "smtp down" });
    expect((await t.stepOf(run.id, "mail")).status).toBe("failed");
  });
});

describe("the error a failure records (test of 2026-12-13, J29)", () => {
  it("keeps what caused it, cause after cause: the name, the code and the message of each", async () => {
    const workflow = testWorkflow("alert", async (ctx) => {
      await ctx.step("notify", async () => {
        // As fetch fails on an address no server has: the reason is in its cause.
        const lookup = Object.assign(new Error("getaddrinfo ENOTFOUND chef.invalid"), {
          code: "ENOTFOUND",
        });
        throw new TypeError("fetch failed", { cause: lookup });
      });
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    const cause = {
      name: "Error",
      code: "ENOTFOUND",
      message: "getaddrinfo ENOTFOUND chef.invalid",
    };
    expect(run.error).toMatchObject({ name: "TypeError", message: "fetch failed", cause });
    expect((await t.stepOf(run.id, "notify")).error).toMatchObject({ cause });
  });

  it("keeps the code of the error itself, a cause that is no error as its text, five causes at most", async () => {
    const looped = Object.assign(new Error("again"), { code: 57 });
    looped.cause = looped;
    const workflow = testWorkflow("chain", async (ctx) => {
      await ctx.step("text", async () => {
        throw Object.assign(new Error("refused", { cause: "the disk is full" }), { code: "23503" });
      });
    });
    const loop = testWorkflow("loop", async (ctx) => {
      await ctx.step("loop", async () => {
        throw looped;
      });
    });
    const engine = await t.engine({ workflows: [workflow, loop] });

    const text = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");
    expect(text.error).toMatchObject({
      code: "23503",
      message: "refused",
      cause: { message: "the disk is full" },
    });
    // An error that is its own cause: five, and no more.
    const run = await t.waitForRun(await engine.trigger(loop.slug, {}), "failed");
    let depth = 0;
    for (let at = run.error as { cause?: unknown }; at.cause; at = at.cause as typeof at) {
      expect(at.cause).toMatchObject({ name: "Error", code: "57", message: "again" });
      depth += 1;
    }
    expect(depth).toBe(5);
  });
});

describe("a refusal without a message (test of 2026-12-13, J20)", () => {
  it("says in French that the workflow refused, with its status", async () => {
    const workflow = testWorkflow("lookup", async (ctx) => {
      await ctx.step("find", async (): Promise<never> => {
        throw new WorkflowError(404);
      });
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({
      status: 404,
      message: "The workflow refused the request (status 404).",
    });
  });
});

describe("the error of a statement Postgres refused (test of 2026-12-13, J37)", () => {
  it("keeps the detail, the constraint, the table and the column Postgres gives in its cause", async () => {
    const workflow = testWorkflow("invoice", async (ctx) => {
      await ctx.step("create", async () => {
        // As Drizzle wraps the error of pg, which has these fields.
        const refused = Object.assign(
          new Error('duplicate key value violates unique constraint "invoices_number_unique"'),
          {
            code: "23505",
            detail: "Key (number)=(F-1) already exists.",
            constraint: "invoices_number_unique",
            table: "invoices",
            severity: "ERROR",
          },
        );
        throw new Error('Failed query: insert into "invoices" ("number") values ($1)', {
          cause: refused,
        });
      });
    });
    const engine = await t.engine({ workflows: [workflow] });

    const run = await t.waitForRun(await engine.trigger(workflow.slug, {}), "failed");

    expect(run.error).toMatchObject({
      cause: {
        code: "23505",
        detail: "Key (number)=(F-1) already exists.",
        constraint: "invoices_number_unique",
        table: "invoices",
      },
    });
    // Not every field of pg: those that say which row and which rule.
    expect((run.error as { cause: object }).cause).not.toHaveProperty("severity");
  });
});
