import { describe, expect, it } from "vitest";

import { indexProject, readFile } from "./index";
import { demoFiles } from "./test-corpus";
import type { IndexedWorkflow, OutlineNode, StepAction } from "./types";
import { walkOutline } from "./workflow";

// What a step written as a method does, action by action (P11 of the big test): the queries of the
// subset with their check, the HTTP calls, the emissions and what it returns, the rest as code.
// The editor draws them as rows of the step, which keeps its status in a run: the engine replays
// the step whole.

const PATH = "apps/api/src/orders/workflows/cancel.workflow.ts";

/** A workflow whose steps are the methods given, with the imports they may use. */
const workflowWith = (methods: string, calls: string) => `import { Inject } from "@nestjs/common";
import { type Db, ordersTable, orderItemsTable } from "@repo/db";
import { emit, Step, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";

import { orderCancelledEvent } from "#src/orders/events/order-cancelled.event";
import { Workflow } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

@Workflow({ slug: "cancel", name: "Cancel", version: 1, trigger: { type: "manual" } })
export class CancelWorkflow {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
${calls}
  }
${methods}
}
`;

const stepsOf = (text: string) => {
  const steps = new Map<string, Extract<OutlineNode, { kind: "step" }>>();
  const workflow = readFile(PATH, text).elements[0] as IndexedWorkflow;
  walkOutline(workflow.outline, (node) => {
    if (node.kind === "step") steps.set(node.key, node);
  });
  return steps;
};

/** The actions of the only step, `order`, whose method body is `body`. */
const actionsOf = (body: string, settings = "") => {
  const text = workflowWith(
    `
  @Step(${settings})
  async order(orderId: string) {
${body}
  }`,
    "    await this.order(input.order_id);",
  );
  const actions = stepsOf(text).get("order")?.actions;
  return { text, actions };
};

/** What each action is, and the text it covers. */
const read = ({ text, actions }: { text: string; actions: StepAction[] | undefined }) =>
  actions?.map((action) => ({ kind: action.kind, code: text.slice(action.at.from, action.at.to) }));

describe("the actions of a step written as a method", () => {
  it("reads its queries with their check, and what it returns, in the order of its code", () => {
    const order = actionsOf(`    const [order] = await this.db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);
    if (!order) throw new WorkflowError(404, "Order not found");
    await this.db.update(ordersTable).set({ status: "cancelled" }).where(eq(ordersTable.id, orderId));
    return order;`);

    expect(read(order)).toEqual([
      {
        kind: "database",
        // The query and its check: what « Si absent » says is part of it.
        code: expect.stringMatching(/^const \[order\] = await this\.db[^]*"Order not found"\);$/),
      },
      { kind: "database", code: expect.stringMatching(/^await this\.db\.update\(ordersTable\)/) },
      { kind: "return", code: "return order;" },
    ]);
    const [lookup, update, answer] = order.actions ?? [];
    expect(lookup).toMatchObject({
      kind: "database",
      database: {
        operation: "read",
        table: { local: "ordersTable", from: "@repo/db" },
        noRow: { status: 404, message: "Order not found" },
      },
    });
    expect(update).toMatchObject({
      kind: "database",
      database: {
        operation: "update",
        values: { fields: [{ name: "status", value: { kind: "fixed", fixed: "cancelled" } }] },
      },
    });
    expect(answer).toEqual({ kind: "return", at: expect.any(Object), value: "order" });
  });

  it("reads its HTTP calls and its emissions, and the statements around them as code", () => {
    const notify = actionsOf(`    const body = renderTemplate("order-cancelled", {
      id: orderId,
    });
    const sent = await httpRequest({ method: "POST", url: "https://mail.example/send", body });
    await emit(orderCancelledEvent, { order_id: orderId, reason: "stock" });
    console.log(sent.status);
    console.log("done");`);

    expect(read(notify)).toEqual([
      { kind: "code", code: expect.stringMatching(/^const body = renderTemplate[^]*\}\);$/) },
      { kind: "http", code: expect.stringMatching(/^const sent = await httpRequest/) },
      { kind: "emit", code: expect.stringMatching(/^await emit\(orderCancelledEvent/) },
      // Two statements one after the other the reader does not know: one action.
      { kind: "code", code: 'console.log(sent.status);\n    console.log("done");' },
    ]);
    const [, call, emission] = notify.actions ?? [];
    expect(call).toMatchObject({
      kind: "http",
      detail: "POST https://mail.example/send",
      request: { method: "POST", url: { kind: "fixed", fixed: "https://mail.example/send" } },
    });
    // Given by its definition: a reference, until the project names it.
    expect(emission).toMatchObject({
      kind: "emit",
      reference: { local: "orderCancelledEvent", from: "#src/orders/events/order-cancelled.event" },
    });
  });

  it("keeps the check of an insert in it, and reads a loop and a return that calls as code", () => {
    const reserve = actionsOf(
      `    for (const line of lines) {
      await this.db.update(ordersTable).set({ status: "held" }).where(eq(ordersTable.id, line));
    }
    const [created] = await this.db.insert(ordersTable).values({ status: "new" }).returning();
    if (!created) throw new Error("orders: the row was not written");
    await this.db.insert(orderItemsTable).values({ order_id: created.id });
    return created.items.map((item) => item.id);`,
      "{ transactional: true }",
    );

    expect(read(reserve)?.map((action) => action.kind)).toEqual([
      "code",
      "database",
      "database",
      "code",
    ]);
    const [, insert] = reserve.actions ?? [];
    // An insert always gives its row: its check is no failure of the run.
    expect(insert).toMatchObject({ kind: "database", database: { operation: "insert" } });
    expect(insert?.kind === "database" && insert.database).not.toHaveProperty("noRow");
    expect(read(reserve)?.[1]?.code).toMatch(/"orders: the row was not written"\);$/);
  });

  it("gives none to a step that does one thing, which its row says already", () => {
    // An HTTP call.
    expect(
      actionsOf(`    return httpRequest({ method: "GET", url: "https://risk.example" });`).actions,
    ).toBeUndefined();
    // A query alone.
    expect(
      actionsOf(
        `    await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));`,
      ).actions,
    ).toBeUndefined();
    // Code alone, one statement or several. (Rows read with `select().from(…)` are a query the
    // reader knows since J16: a raw query stays code.)
    expect(
      actionsOf(`    const rows = await this.db.execute(sql\`select id from orders\`);
    return rows.map((row) => row.id);`).actions,
    ).toBeUndefined();
    // What it returns, alone.
    expect(actionsOf(`    return { order: orderId };`).actions).toBeUndefined();
    // An empty body.
    expect(actionsOf("").actions).toBeUndefined();
  });

  it("counts the check of a query as an action: a read and its check are two", () => {
    const guarded = actionsOf(`    const [order] = await this.db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);
    if (!order) throw new WorkflowError(404, "Order not found");`);
    expect(read(guarded)?.map((action) => action.kind)).toEqual(["database"]);
  });

  it("reads the actions of the demo's steps", () => {
    const index = indexProject(demoFiles());
    const steps = new Map<string, Extract<OutlineNode, { kind: "step" }>>();
    for (const element of index.elements) {
      if (element.kind !== "workflow") continue;
      walkOutline(element.outline, (node) => {
        if (node.kind === "step") steps.set(`${element.slug}.${node.fullKey}`, node);
      });
    }
    const kinds = (key: string) => steps.get(key)?.actions?.map((action) => action.kind);
    expect(kinds("cancel-order.order")).toEqual(["database", "return"]);
    expect(kinds("checkout.reserve")).toEqual(["code", "database", "database", "emit", "return"]);
    // One call alone: its row says it.
    expect(kinds("checkout.charge")).toBeUndefined();
  });

  it("names the tables and the events of its actions with the project, as its row", () => {
    const index = indexProject(demoFiles());
    const checkout = index.elements.find(
      (element): element is IndexedWorkflow =>
        element.kind === "workflow" && element.slug === "checkout",
    );
    let reserve: StepAction[] | undefined;
    walkOutline(checkout?.outline ?? [], (node) => {
      if (node.kind === "step" && node.key === "reserve") reserve = node.actions;
    });
    expect(
      reserve?.map((action) =>
        action.kind === "database"
          ? action.database.tableName
          : action.kind === "emit"
            ? action.event
            : action.kind,
      ),
    ).toEqual(["code", "orders", "order_items", "order.placed", "return"]);
  });
});
