import { describe, expect, it } from "vitest";

import { indexProject, readFile } from "./index";
import type { IndexedWorkflow, OutlineNode } from "./types";
import { walkOutline } from "./workflow";

// The steps that read or write the database, written in plain Drizzle (ADR 0023): the reader
// knows the forms the generator writes (owner, 2026-12-06), and reads anything else as code.

const PATH = "apps/api/src/orders/workflows/stock.workflow.ts";

/** A workflow whose steps are the methods given, with the imports they may use. */
const workflowWith = (methods: string, calls: string) => `import { Inject } from "@nestjs/common";
import { type Db, ordersTable, productsTable } from "@repo/db";
import { emit, Step, WorkflowError } from "@repo/workflow";
import { and, count, eq, gte, ilike, inArray, isNotNull, isNull, like, lt, ne, or, sql, sum } from "drizzle-orm";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { Workflow } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

@Workflow({ slug: "stock", name: "Stock", version: 1, trigger: { type: "manual" } })
export class StockWorkflow {
  constructor(
    @Inject(WORKFLOW_DB) private readonly db: Db,
    private readonly cache: Cache,
  ) {}

  async run(input: Input) {
${calls}
  }
${methods}
}
`;

const GENERATED = workflowWith(
  `
  @Step()
  async order(orderId: string) {
    const [orderRow] = await this.db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);
    if (!orderRow) {
      throw new WorkflowError(404, "Unknown order");
    }
    return orderRow;
  }

  @Step()
  async maybe(orderId: string) {
    const [maybeRow] = await this.db.select().from(ordersTable).where(eq(ordersTable.id, orderId)).limit(1);
    return maybeRow ?? null;
  }

  @Step({ transactional: true })
  async save(email: string, total: number) {
    const [saveRow] = await this.db
      .insert(ordersTable)
      .values({ customer_email: email, total_cents: total })
      .returning();
    if (!saveRow) {
      throw new Error("orders: the row was not written");
    }
    return saveRow;
  }

  @Step({ transactional: true })
  async reserve(productId: string, quantity: number) {
    const reserveRows = await this.db
      .update(productsTable)
      .set({ stock: sql\`\${productsTable.stock} - \${quantity}\` })
      .where(and(eq(productsTable.id, productId), gte(productsTable.stock, quantity)))
      .returning({ id: productsTable.id });
    if (reserveRows.length === 0) throw new WorkflowError(409, "Not enough stock");
    return { count: reserveRows.length };
  }

  @Step({ transactional: true })
  async pay(orderId: string) {
    await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));
    await emit(orderPaidEvent, { order_id: orderId });
  }`,
  `    const order = await this.order(input.order_id);
    await this.maybe(input.order_id);
    await this.save(input.email, order.total_cents);
    await this.reserve(input.product_id, input.quantity);
    await this.pay(order.id);`,
);

const stepsOf = (text: string) => {
  const steps = new Map<string, Extract<OutlineNode, { kind: "step" }>>();
  const workflow = readFile(PATH, text).elements[0] as IndexedWorkflow;
  walkOutline(workflow.outline, (node) => {
    if (node.kind === "step") steps.set(node.key, node);
  });
  return steps;
};
const databaseOf = (text: string, key: string) => stepsOf(text).get(key)?.database;
/** What the reader reads of a read whose `where` is `condition`. */
const whereIn = (condition: string) =>
  databaseOf(
    workflowWith(
      `
  @Step()
  async order(orderId: string) {
    const [row] = await this.db.select().from(ordersTable).where(${condition}).limit(1);
    return row;
  }`,
      "    await this.order(input.order_id);",
    ),
    "order",
  )?.where;

describe("the database steps the reader reads", () => {
  it("reads a read, an insert and an update as the generator writes them", () => {
    const table = { local: "ordersTable", from: "@repo/db" };
    const order = databaseOf(GENERATED, "order");
    // Where the query is, `await` aside: its values read the names of the method there.
    expect(GENERATED.slice(order?.at.from, order?.at.to)).toMatch(
      /^this\.db\s+\.select\(\)[^;]*\.limit\(1\)$/,
    );
    expect(order).toEqual({
      operation: "read",
      at: expect.any(Object),
      table,
      where: {
        connective: "and",
        conditions: [
          { column: "id", operator: "eq", value: { kind: "reference", code: "orderId" } },
        ],
      },
      noRow: { status: 404, message: "Unknown order" },
    });
    // Read without a check: what it returns says nothing more of it.
    expect(databaseOf(GENERATED, "maybe")).toEqual({
      operation: "read",
      at: expect.any(Object),
      table,
      where: {
        connective: "and",
        conditions: [expect.objectContaining({ column: "id", operator: "eq" })],
      },
    });
    // The check that an insert gave its row is no failure of the run: it always gives one.
    expect(databaseOf(GENERATED, "save")).toEqual({
      operation: "insert",
      at: expect.any(Object),
      table,
      values: {
        fields: [
          { name: "customer_email", value: { kind: "reference", code: "email" } },
          { name: "total_cents", value: { kind: "reference", code: "total" } },
        ],
      },
      // `.returning()`: every column of the row it wrote.
      returned: "all",
    });
    expect(databaseOf(GENERATED, "reserve")).toEqual({
      operation: "update",
      at: expect.any(Object),
      table: { local: "productsTable", from: "@repo/db" },
      where: {
        connective: "and",
        conditions: [
          { column: "id", operator: "eq", value: { kind: "reference", code: "productId" } },
          { column: "stock", operator: "gte", value: { kind: "reference", code: "quantity" } },
        ],
      },
      values: {
        fields: [
          {
            name: "stock",
            value: { kind: "expression", code: "sql`${productsTable.stock} - ${quantity}`" },
          },
        ],
      },
      returned: ["id"],
      noRow: { status: 409, message: "Not enough stock" },
    });
  });

  it("reads an update that emits with its writes, and keeps what its step is", () => {
    const pay = stepsOf(GENERATED).get("pay");
    expect(pay).toMatchObject({
      does: "transaction",
      database: {
        operation: "update",
        where: { conditions: [expect.objectContaining({ column: "id" })] },
        values: { fields: [{ name: "status", value: { kind: "fixed", fixed: "paid" } }] },
      },
      emitReferences: [{ local: "orderPaidEvent" }],
    });
    expect(pay?.database?.noRow).toBeUndefined();
  });

  it("reads the conditions an `or` holds, and groups of them in parentheses", () => {
    const id = { column: "id", operator: "eq", value: { kind: "reference", code: "orderId" } };
    const small = {
      column: "total_cents",
      operator: "lt",
      value: { kind: "fixed", code: "5", fixed: 5 },
    };
    const unpaid = {
      column: "status",
      operator: "ne",
      value: { kind: "fixed", code: '"paid"', fixed: "paid" },
    };
    expect(whereIn("or(eq(ordersTable.id, orderId), lt(ordersTable.total_cents, 5))")).toEqual({
      connective: "or",
      conditions: [id, small],
    });
    expect(
      whereIn(
        'and(eq(ordersTable.id, orderId), or(lt(ordersTable.total_cents, 5), ne(ordersTable.status, "paid")))',
      ),
    ).toEqual({
      connective: "and",
      conditions: [id, { connective: "or", conditions: [small, unpaid] }],
    });
    // A group of one, as one starts; an `and` in an `or`.
    expect(
      whereIn(
        "or(and(eq(ordersTable.id, orderId), lt(ordersTable.total_cents, 5)), and(lt(ordersTable.total_cents, 5)))",
      ),
    ).toEqual({
      connective: "or",
      conditions: [
        { connective: "and", conditions: [id, small] },
        { connective: "and", conditions: [small] },
      ],
    });
  });

  it("reads « contient », « est dans », « est vide » and its contrary, others as code", () => {
    const one = (condition: object) => ({ connective: "and", conditions: [condition] });
    expect(whereIn("isNull(ordersTable.shipped_at)")).toEqual(
      one({ column: "shipped_at", operator: "isNull" }),
    );
    expect(whereIn("isNotNull(ordersTable.shipped_at)")).toEqual(
      one({ column: "shipped_at", operator: "isNotNull" }),
    );
    // « Contient » a text: what is between the `%`, its escapes read.
    expect(whereIn('ilike(ordersTable.customer_email, "%dupont%")')).toEqual(
      one({
        column: "customer_email",
        operator: "ilike",
        value: { kind: "fixed", code: '"dupont"', fixed: "dupont" },
      }),
    );
    expect(whereIn('ilike(ordersTable.status, "%50\\\\%\\\\_off%")')).toEqual(
      one({
        column: "status",
        operator: "ilike",
        value: { kind: "fixed", code: '"50%_off"', fixed: "50%_off" },
      }),
    );
    // Or what a name holds, between `%` in a template.
    expect(whereIn("ilike(ordersTable.customer_email, `%${orderId}%`)")).toEqual(
      one({
        column: "customer_email",
        operator: "ilike",
        value: { kind: "reference", code: "orderId" },
      }),
    );
    // « Est dans » a list, or a name that holds one.
    expect(whereIn('inArray(ordersTable.status, ["paid", "shipped"])')).toEqual(
      one({
        column: "status",
        operator: "inArray",
        value: { kind: "expression", code: '["paid", "shipped"]' },
      }),
    );
    expect(whereIn("inArray(ordersTable.id, orderId)")).toEqual(
      one({ column: "id", operator: "inArray", value: { kind: "reference", code: "orderId" } }),
    );
    // A pattern « contient » cannot say: it starts with, a `_` that matches any character, a
    // last `%` escaped, a template with more than a name between `%`.
    for (const code of [
      'ilike(ordersTable.status, "paid%")',
      'ilike(ordersTable.status, "%pa_d%")',
      'ilike(ordersTable.status, "%paid\\\\%")',
      "ilike(ordersTable.status, `%${orderId}`)",
      "ilike(ordersTable.status, `%${orderId}-${orderId}%`)",
      "ilike(ordersTable.status, `%${'paid'}%`)",
      'inArray(ordersTable.status, "paid")',
      "isNull(ordersTable.shipped_at, orderId)",
      "isNull(orderId)",
    ]) {
      expect(whereIn(code)).toEqual({ code });
    }
  });

  it("gives the conditions as code when they are not each a comparison of a column", () => {
    // Parentheses in parentheses, or an `or` that holds nothing.
    expect(
      whereIn(
        "and(eq(ordersTable.id, orderId), or(lt(ordersTable.total_cents, 5), and(gte(ordersTable.total_cents, 1))))",
      ),
    ).toHaveProperty("code");
    expect(whereIn("or()")).toEqual({ code: "or()" });
    expect(whereIn('like(ordersTable.status, "%paid%")')).toEqual({
      code: 'like(ordersTable.status, "%paid%")',
    });
    // The value first, a column of another table, an `and` with something else in it.
    expect(whereIn("eq(orderId, ordersTable.id)")).toEqual({ code: "eq(orderId, ordersTable.id)" });
    expect(whereIn("eq(productsTable.id, orderId)")).toHaveProperty("code");
    expect(whereIn("and(eq(ordersTable.id, orderId), sql`true`)")).toHaveProperty("code");
    expect(whereIn('ne(ordersTable.status, "paid")')).toEqual({
      connective: "and",
      conditions: [
        {
          column: "status",
          operator: "ne",
          value: { kind: "fixed", code: '"paid"', fixed: "paid" },
        },
      ],
    });
  });

  it("reads as code a body that does more, or a query outside the subset", () => {
    const read = (body: string) =>
      databaseOf(
        workflowWith(
          `
  @Step()
  async order(orderId: string) {
${body}
  }`,
          "    await this.order(input.order_id);",
        ),
        "order",
      );
    const query = "this.db.select().from(ordersTable).where(eq(ordersTable.id, orderId))";
    expect(read(`    const [row] = await ${query}.limit(1);\n    return row;`)).toBeDefined();
    // Every row given back, or the first of two: no « Lire une ligne ». All the rows kept under a
    // name are « Lire des lignes » (J16), however few.
    expect(read(`    return ${query};`)).toBeUndefined();
    expect(read(`    const [row] = await ${query}.limit(2);\n    return row;`)).toBeUndefined();
    expect(read(`    const rows = await ${query}.limit(1);\n    return rows;`)?.operation).toBe(
      "list",
    );
    // Another statement, a return that calls, a failure that is not the engine's.
    expect(
      read(`    const [row] = await ${query}.limit(1);\n    console.log(row);\n    return row;`),
    ).toBeUndefined();
    expect(
      read(`    const [row] = await ${query}.limit(1);\n    return String(row);`),
    ).toBeUndefined();
    expect(
      read(
        `    const [row] = await ${query}.limit(1);\n    if (!row) throw new Error("none");\n    return row;`,
      ),
    ).toBeUndefined();
    // A `let`, a type on the name, another field than the database, no `await`.
    expect(read(`    let [row] = await ${query}.limit(1);\n    return row;`)).toBeUndefined();
    expect(
      read(`    const [row]: Order[] = await ${query}.limit(1);\n    return row;`),
    ).toBeUndefined();
    expect(
      read(`    await this.cache.update(ordersTable).set({ status: "paid" });`),
    ).toBeUndefined();
    expect(read(`    this.db.update(ordersTable).set({ status: "paid" });`)).toBeUndefined();
    // An update that names its rows without returning them gives none: not one of the subset.
    expect(
      read(
        `    const rows = await this.db.update(ordersTable).set({ status: "paid" });\n    return rows;`,
      ),
    ).toBeUndefined();
  });

  it("reads the columns a read keeps of its row (« Champs gardés »), and its code when written otherwise", () => {
    const read = (select: string) =>
      databaseOf(
        workflowWith(
          `
  @Step()
  async order(orderId: string) {
    const [row] = await this.db.select(${select}).from(ordersTable).where(eq(ordersTable.id, orderId)).limit(1);
    return row;
  }`,
          "    await this.order(input.order_id);",
        ),
        "order",
      );
    // All of them: nothing more to say.
    expect(read("")).toEqual(expect.not.objectContaining({ kept: expect.anything() }));
    expect(read("{ total_cents: ordersTable.total_cents, id: ordersTable.id }")?.kept).toEqual([
      "total_cents",
      "id",
    ]);
    // Still a read of its table, its columns written otherwise: under another name, of another
    // table, computed, spread, none at all.
    for (const select of [
      "{ orderId: ordersTable.id }",
      "{ id: productsTable.id }",
      "{ total: sql`sum(${ordersTable.total_cents})` }",
      "{ ...columns }",
      "{}",
      "columns",
    ]) {
      expect(read(select)).toMatchObject({ operation: "read", kept: { code: select } });
    }
  });

  it("names the table of a step with the project, when one table of the package exports it", () => {
    const table = (path: string, local = "ordersTable") => ({
      path,
      text: `import { snakeCase, text } from "drizzle-orm/pg-core";\n\nexport const ${local} = snakeCase.table("orders", { id: text() });\n`,
    });
    const named = (files: { path: string; text: string }[]) => {
      const index = indexProject([{ path: PATH, text: GENERATED }, ...files]);
      const workflow = index.elements.find(
        (element): element is IndexedWorkflow => element.kind === "workflow",
      );
      const order = workflow?.outline.find((node) => node.kind === "step" && node.key === "order");
      return order?.kind === "step" ? order.database?.tableName : undefined;
    };
    expect(named([table("packages/db/src/tables/orders.table.ts")])).toBe("orders");
    // Two tables of the package under that name: which one it imports, the index cannot say.
    expect(
      named([
        table("packages/db/src/tables/orders.table.ts"),
        table("packages/db/src/legacy/orders.table.ts"),
      ]),
    ).toBeUndefined();
    expect(named([table("packages/other/src/tables/orders.table.ts")])).toBeUndefined();
  });
});

describe("rows read together, and rows deleted (test of 2026-12-13, J16)", () => {
  const table = { local: "ordersTable", from: "@repo/db" };
  const byOrder = {
    connective: "and",
    conditions: [{ column: "id", operator: "eq", value: { kind: "reference", code: "orderId" } }],
  };
  /** What the reader reads of the step `hours`, its body `body`. */
  const stepWith = (body: string, decorator = "@Step()") =>
    databaseOf(
      workflowWith(
        `
  ${decorator}
  async hours(orderId: string) {
${body}
  }`,
        "    await this.hours(input.order_id);",
      ),
      "hours",
    );
  const rowsOf = (query: string, after = "") =>
    stepWith(`    const rows = await this.db${query};${after}\n    return rows;`);

  it("reads the rows a step gives together, at most so many, with their conditions and their columns", () => {
    expect(
      rowsOf(".select().from(ordersTable).where(eq(ordersTable.id, orderId)).limit(100)"),
    ).toEqual({ operation: "list", at: expect.any(Object), table, where: byOrder, limit: 100 });
    // Every row of the table: no condition, no limit.
    expect(rowsOf(".select().from(ordersTable)")).toEqual({
      operation: "list",
      at: expect.any(Object),
      table,
      where: { connective: "and", conditions: [] },
    });
    // One row at most is still rows, when the step keeps them all: a list of one.
    expect(rowsOf(".select().from(ordersTable).limit(1)")).toMatchObject({
      operation: "list",
      limit: 1,
    });
    // The columns kept of each row, as a read keeps them.
    expect(
      rowsOf(".select({ id: ordersTable.id, status: ordersTable.status }).from(ordersTable)"),
    ).toMatchObject({ operation: "list", kept: ["id", "status"] });
    // An order, which the form does not write: kept as its code.
    expect(
      rowsOf(".select().from(ordersTable).orderBy(desc(ordersTable.created_at)).limit(20)"),
    ).toMatchObject({
      operation: "list",
      order: { code: "desc(ordersTable.created_at)" },
      limit: 20,
    });
    // The run fails when no row comes back, as a read fails.
    expect(
      rowsOf(
        ".select().from(ordersTable).where(eq(ordersTable.id, orderId))",
        '\n    if (rows.length === 0) {\n      throw new WorkflowError(404, "Aucune heure");\n    }',
      ),
    ).toMatchObject({ operation: "list", noRow: { status: 404, message: "Aucune heure" } });
  });

  it("reads as code rows it cannot say: a limit that is no whole number above 0, an order out of place", () => {
    for (const query of [
      ".select().from(ordersTable).limit(count)",
      ".select().from(ordersTable).limit(0)",
      ".select().from(ordersTable).limit(1.5)",
      ".select().from(ordersTable).limit(10).where(eq(ordersTable.id, orderId))",
      ".select().from(ordersTable).limit(10).orderBy(ordersTable.id)",
    ]) {
      expect(rowsOf(query)).toBeUndefined();
    }
    // Rows read and kept nowhere, or given back as the query itself: nothing for the steps after.
    expect(stepWith("    await this.db.select().from(ordersTable);")).toBeUndefined();
    expect(stepWith("    return this.db.select().from(ordersTable);")).toBeUndefined();
  });

  it("reads a delete, its conditions, and its failure when it deletes no row", () => {
    const transactional = "@Step({ transactional: true })";
    expect(
      stepWith(
        "    await this.db.delete(ordersTable).where(eq(ordersTable.id, orderId));",
        transactional,
      ),
    ).toEqual({ operation: "delete", at: expect.any(Object), table, where: byOrder });
    // The one a step added from the menu starts with: « id est dans [] », which deletes nothing.
    expect(
      stepWith("    await this.db.delete(ordersTable).where(inArray(ordersTable.id, []));"),
    ).toMatchObject({
      operation: "delete",
      where: {
        conditions: [
          { column: "id", operator: "inArray", value: { kind: "expression", code: "[]" } },
        ],
      },
    });
    expect(stepWith("    await this.db.delete(ordersTable);")).toMatchObject({
      operation: "delete",
      where: { connective: "and", conditions: [] },
    });
    // It gives back the rows it deletes, to fail when there are none.
    expect(
      stepWith(
        '    const rows = await this.db.delete(ordersTable).where(eq(ordersTable.id, orderId)).returning();\n    if (rows.length === 0) throw new WorkflowError(404, "Rien à supprimer");',
        transactional,
      ),
    ).toMatchObject({ operation: "delete", noRow: { status: 404, message: "Rien à supprimer" } });
    // Rows named that the query does not give back, a table that is no name: code.
    expect(
      stepWith("    const rows = await this.db.delete(ordersTable);\n    return rows;"),
    ).toBeUndefined();
    expect(stepWith("    await this.db.delete(tables.orders);")).toBeUndefined();
  });
});

describe("rows counted, and a column totalled (test of 2026-12-13, J16)", () => {
  const table = { local: "ordersTable", from: "@repo/db" };
  const stepWith = (body: string) =>
    databaseOf(
      workflowWith(
        `
  @Step()
  async total(orderId: string) {
${body}
  }`,
        "    await this.total(input.order_id);",
      ),
      "total",
    );
  const aggregate = (select: string, where = "", value = "total") =>
    stepWith(
      `    const [row] = await this.db.select({ ${select} }).from(ordersTable)${where};\n    return row?.${value} ?? 0;`,
    );

  it("reads a count of rows and a total of a column, with their conditions", () => {
    expect(aggregate("count: count()", "", "count")).toEqual({
      operation: "count",
      at: expect.any(Object),
      table,
      where: { connective: "and", conditions: [] },
    });
    expect(
      aggregate(
        "total: sum(ordersTable.total_cents).mapWith(Number)",
        '.where(eq(ordersTable.status, "paid"))',
      ),
    ).toEqual({
      operation: "sum",
      at: expect.any(Object),
      table,
      summed: "total_cents",
      where: {
        connective: "and",
        conditions: [
          {
            column: "status",
            operator: "eq",
            value: { kind: "fixed", code: '"paid"', fixed: "paid" },
          },
        ],
      },
    });
  });

  it("reads as code a count or a total it cannot say", () => {
    for (const select of [
      // A total as Drizzle gives it, a text: the form writes a number.
      "total: sum(ordersTable.total_cents)",
      "total: sum(ordersTable.total_cents).mapWith(String)",
      "total: sum(productsTable.stock).mapWith(Number)",
      "total: avg(ordersTable.total_cents).mapWith(Number)",
      "count: count(ordersTable.id)",
      "count: count(), total: sum(ordersTable.total_cents).mapWith(Number)",
    ]) {
      expect(aggregate(select)).toBeUndefined();
    }
    // Rows kept all together, or a limit: no count.
    expect(
      stepWith(
        "    const rows = await this.db.select({ count: count() }).from(ordersTable);\n    return rows;",
      ),
    ).toMatchObject({ operation: "list", kept: { code: "{ count: count() }" } });
    expect(
      stepWith(
        "    const [row] = await this.db.select({ count: count() }).from(ordersTable).limit(1);\n    return row;",
      ),
    ).toMatchObject({ operation: "read", kept: { code: "{ count: count() }" } });
  });
});
