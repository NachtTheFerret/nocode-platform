import { describe, expect, it } from "vitest";

import { indexProject, readFile, resolveWorkflow } from "./index";
import type { IndexedWorkflow, OutlineNode } from "./types";

// A workflow written as plain code (ADR 0023): its steps are methods decorated `@Step`, the engine
// is imported, and the reader finds what each step is, and what the engine cannot see.

const CHECKOUT_PATH = "apps/api/src/orders/workflows/checkout.workflow.ts";
const CHECKOUT = `import { emit, group, rollback, sleep, Step, waitFor, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";

import { Invoices } from "#src/billing/functions/invoices.function";
import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";
import { orderPlacedEvent } from "#src/orders/events/order-placed.event";
import { Workflow } from "#src/workflows/workflow.decorator";

@Workflow({
  slug: "checkout",
  trigger: { type: "http" },
  input: checkoutInput,
  emits: ["order.placed"],
  waits: ["order.delivered"],
})
export class CheckoutWorkflow {
  constructor(private readonly invoices: Invoices) {}

  async run(input: CheckoutInput) {
    const order = await this.reserve(input);
    try {
      await this.charge(order);
    } catch {
      await rollback();
      throw new WorkflowError(402, "Payment declined");
    } finally {
      await this.log(order.id);
    }
    for (const item of input.items) {
      await group(\`pick[\${item.sku}]\`, async () => {
        await this.log(item.sku);
        await this.log(item.sku);
      });
    }
    await sleep("2h");
    const delivered = await waitFor(orderDeliveredEvent, {
      match: { order_id: order.id },
      timeout: "10d",
    });
    await this.invoices.send(order.id);
    return delivered;
  }

  @Step({ transactional: true })
  async reserve(input: CheckoutInput) {
    await emit(orderPlacedEvent, { order_id: "o1" });
    return { id: "o1" };
  }

  @Step({ attempts: 3, backoff: "2s", undo: "refund" })
  async charge(order: Order) {
    return httpRequest({ method: "POST", url: "https://payments.example/charges" });
  }

  @Step({ attempts: 5 })
  async refund(charge: unknown, order: Order) {
    return "refunded";
  }

  @Step()
  async log(what: string) {
    return what;
  }
}
`;

const PROJECT = [
  { path: CHECKOUT_PATH, text: CHECKOUT },
  {
    path: "apps/api/src/orders/events/order-delivered.event.ts",
    text: `export const orderDeliveredEvent = defineEvent("order.delivered", z.object({ order_id: z.string() }));\n`,
  },
  {
    path: "apps/api/src/orders/events/order-placed.event.ts",
    text: `export const orderPlacedEvent = defineEvent("order.placed", z.object({ order_id: z.string() }));\n`,
  },
  {
    path: "apps/api/src/billing/functions/invoices.function.ts",
    text: `@WorkflowFunction({ slug: "invoices" })
export class Invoices {
  @Step({ attempts: 2 })
  async send(id: string) {
    return id;
  }
}
`,
  },
  {
    path: "apps/api/src/orders/orders.module.ts",
    text: `import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";

@Module({ providers: [CheckoutWorkflow] })
export class OrdersModule {}
`,
  },
];

/** Every key of an outline, at any depth, in the order of the code. */
function keysOf(outline: OutlineNode[]): string[] {
  return outline.flatMap((node) => {
    const own = "fullKey" in node && node.fullKey !== undefined ? [node.fullKey] : [];
    switch (node.kind) {
      case "step":
        return [...own, ...keysOf(node.undo)];
      case "try":
        return [...own, ...keysOf(node.try), ...keysOf(node.catch), ...keysOf(node.finally)];
      case "if":
        return [...keysOf(node.checks), ...keysOf(node.whenTrue), ...keysOf(node.whenFalse)];
      case "for":
        return keysOf(node.body);
      case "group":
        return [...own, ...keysOf(node.body)];
      default:
        return own;
    }
  });
}

const checkout = () => {
  const index = indexProject(PROJECT);
  const found = index.elements.find(
    (element): element is IndexedWorkflow => element.kind === "workflow",
  );
  if (!found) throw new Error("No workflow");
  return { workflow: found, problems: index.problems };
};

describe("a workflow written as plain code", () => {
  it("is read step by step: its methods, the engine imported, an ordinary try and a group", () => {
    const { workflow, problems } = checkout();

    expect(workflow.outline.map((node) => node.kind)).toEqual([
      "step",
      "try",
      "for",
      "sleep",
      "wait",
      "step",
      "return",
    ]);
    expect(keysOf(workflow.outline)).toEqual([
      "reserve",
      "charge",
      "undo:charge.refund",
      "log",
      "pick[*]",
      "pick[*].log",
      "pick[*].log#2",
      "sleep",
      "wait:order.delivered",
      "invoices.send",
    ]);
    expect(problems).toEqual([]);
  });

  it("knows what each step does, its settings, its method, and what undoes it", () => {
    const [reserve, attempt] = checkout().workflow.outline;

    expect(reserve).toMatchObject({
      kind: "step",
      does: "transaction",
      emits: ["order.placed"],
      // From its decorator.
      method: { line: CHECKOUT.split("\n").indexOf("  @Step({ transactional: true })") + 1 },
    });
    expect(attempt?.kind === "try" && attempt.key).toBeUndefined();
    expect(attempt?.kind === "try" && attempt.try[0]).toMatchObject({
      kind: "step",
      key: "charge",
      does: "http",
      detail: "POST https://payments.example/charges",
      attempts: 3,
      backoff: "2s",
      undo: [{ kind: "step", fullKey: "undo:charge.refund", attempts: 5 }],
    });
    expect(attempt?.kind === "try" && attempt.catch.map((node) => node.kind)).toEqual([
      "rollback",
      "fail",
    ]);
  });

  it("names what only the project knows: an event by its definition, the slug of a function", () => {
    const { workflow } = checkout();
    const wait = workflow.outline[4];
    const send = workflow.outline[5];

    expect(wait).toMatchObject({ kind: "wait", event: "order.delivered", timeout: "10d" });
    expect(send).toMatchObject({ kind: "step", does: "function", detail: "invoices" });
    expect(workflow.emits).toEqual(["order.placed"]);
    expect(workflow.waits).toEqual(["order.delivered"]);
  });

  it("is named the same way in the browser, from the elements the API gives", () => {
    const read = readFile(CHECKOUT_PATH, CHECKOUT).elements[0] as IndexedWorkflow;
    const elements = indexProject(PROJECT).elements.map(({ kind, path, declaredAs, ...rest }) => ({
      kind,
      path,
      ...(declaredAs === undefined ? {} : { declaredAs }),
      ...("name" in rest && rest.name !== undefined ? { name: rest.name } : {}),
      ...("slug" in rest && rest.slug !== undefined ? { slug: rest.slug } : {}),
    }));

    expect(keysOf(resolveWorkflow(read, elements).outline)).toEqual(
      keysOf(checkout().workflow.outline),
    );
    // Read alone, the file only knows the names of its variables.
    expect(keysOf(read.outline)).toContain("wait:orderDeliveredEvent");
  });

  it("numbers a key along one path of the code: each branch of an if counts from the if", () => {
    const text = CHECKOUT.replace(
      '    await sleep("2h");',
      '    if (input.fast) {\n      await this.log("fast");\n    } else {\n      await this.log("slow");\n    }\n    await this.log("after");\n    await sleep("2h");',
    );
    const read = readFile(CHECKOUT_PATH, text).elements[0] as IndexedWorkflow;

    expect(keysOf(read.outline).filter((key) => key.startsWith("log"))).toEqual([
      "log",
      "log#2",
      "log#2",
      "log#3",
    ]);
  });

  it("reads a return in the function of a group as leaving the group: the run goes on after it", () => {
    const text = CHECKOUT.replace(
      '    await sleep("2h");',
      [
        "    for (const attempt of [0, 1]) {",
        "      const paid = await group(`tries[${attempt}]`, async () => {",
        "        const charge = await this.charge(order);",
        "        if (charge.status === 201) {",
        "          return true;",
        "        }",
        "        return false;",
        "      });",
        "      if (paid) return order;",
        "    }",
        '    await sleep("2h");',
      ].join("\n"),
    );
    const read = readFile(CHECKOUT_PATH, text).elements[0] as IndexedWorkflow;
    // The loop of the sample comes first, this one after it.
    const loop = read.outline.filter((node) => node.kind === "for").at(-1);
    const [tries, after] = loop?.kind === "for" ? loop.body : [];

    expect(tries).toMatchObject({
      kind: "group",
      fullKey: "tries[*]",
      body: [
        { kind: "step", fullKey: "tries[*].charge" },
        { kind: "if", whenTrue: [{ kind: "return", value: "true", leaves: "tries[*]" }] },
        { kind: "return", value: "false", leaves: "tries[*]" },
      ],
    });
    // Outside the group, a return answers the run.
    expect(after).toMatchObject({ kind: "if", whenTrue: [{ kind: "return", value: "order" }] });
    expect(after?.kind === "if" && after.whenTrue[0]).not.toHaveProperty("leaves");
  });
});

const MISUSED = `import { rollback, sleep, Step, step } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";

import { Mailer } from "#src/mail/mailer";
import { Workflow } from "#src/workflows/workflow.decorator";

@Workflow({ slug: "misused", trigger: { type: "manual" }, input: schema })
export class MisusedWorkflow {
  constructor(
    private readonly mailer: Mailer,
    private readonly db: Db,
  ) {}

  async run(input: Input) {
    const now = Date.now();
    const rows = await this.db.select().from(orders);
    await this.mailer.send("x");
    this.count = 1;
    this.charge(1);
    await Promise.all([this.charge(2), this.charge(3)]);
    await rollback();
    try {
      await this.charge(4);
    } catch (error) {
      if (error instanceof BankDeclined) await rollback();
    }
    const later = () => Date.now();
    await step("now", () => Date.now());
  }

  @Step({ undo: "nothing" })
  async charge(amount: number) {
    await this.db.insert(orders).values({});
    await sleep("1s");
    return this.log(amount);
  }

  @Step({ transactional: true })
  async log(amount: number) {
    return httpRequest({ method: "POST", url: "https://audit.example" });
  }

  @Step() pick = async () => 1;
}
`;

describe("what the engine cannot see, and the reader says", () => {
  it("finds effects outside steps, state on this, steps not awaited and misplaced primitives", () => {
    const { problems } = readFile("apps/api/src/ops/workflows/misused.workflow.ts", MISUSED);
    const at = (code: string) =>
      problems
        .filter((problem) => problem.code === code)
        .map((problem) => MISUSED.slice(problem.at?.from, problem.at?.to).split("\n")[0]);

    expect(problems.map((problem) => problem.code).toSorted()).toEqual([
      "db-write-not-transactional",
      "effect-outside-step",
      "effect-outside-step",
      "http-in-transaction",
      "instanceof-around-step",
      "primitive-in-step",
      "rollback-outside-catch",
      "service-outside-step",
      "step-in-step",
      "step-not-awaited",
      "step-not-awaited",
      "step-not-awaited",
      "step-not-method",
      "this-written",
      "undo-unknown",
    ]);
    expect(at("effect-outside-step")).toEqual(["Date.now()", "this.db"]);
    expect(at("step-not-awaited")).toEqual(["this.charge(1)", "this.charge(2)", "this.charge(3)"]);
    expect(at("rollback-outside-catch")).toEqual(["rollback()"]);
    expect(problems.find((problem) => problem.code === "service-outside-step")?.severity).toBe(
      "warning",
    );
  });

  it("finds nothing in a workflow written with ctx, the effects of its steps included", () => {
    const text = `@Workflow({ slug: "plain", trigger: { type: "manual" }, input: schema })
export class PlainWorkflow {
  async run(ctx: WorkflowContext, input: Input) {
    const send = (template: string) => (info: StepInfo) => httpRequest({ method: "POST", url: template }, info);
    await ctx.step("welcome", send("welcome"));
    await ctx.step("now", async () => Date.now());
    await ctx.step("write", async () => ctx.db.insert(orders).values({}), { transactional: true });
  }
}
`;

    expect(readFile("apps/api/src/ops/workflows/plain.workflow.ts", text).problems).toEqual([]);
  });
});
