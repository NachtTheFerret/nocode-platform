import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow, methodCode, type NewPart, readFile } from "./index";
import type { IndexedWorkflow, OutlineNode } from "./types";
import { walkOutline } from "./workflow";

// What the writer makes of a database step changed in its drawer (F-tiroirs-donnees): the
// conditions of its `where`, the columns it writes, and its failure when no row comes back. Each
// change leaves a step the reader reads again as the same operation.

const PATH = "apps/api/src/orders/workflows/stock.workflow.ts";

const STOCK = `import { Inject } from "@nestjs/common";
import { type Db, ordersTable, productsTable } from "@repo/db";
import { Step, WorkflowError } from "@repo/workflow";
import { eq } from "drizzle-orm";

import { Workflow } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

@Workflow({ slug: "stock", name: "Stock", version: 1, trigger: { type: "manual" } })
export class StockWorkflow {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    const order = await this.order(input.order_id);
    await this.save(input.email, order.total_cents);
    await this.mark(order.id, "paid");
    if (order.total_cents > 100) {
      throw new WorkflowError(402, "Too much");
    }
  }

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

  @Step({ transactional: true })
  async save(email: string, total: number) {
    await this.db.insert(ordersTable).values({ customer_email: email, total_cents: total });
  }

  @Step({ transactional: true })
  async mark(orderId: string, status: Status) {
    await this.db.update(productsTable).set({ status }).where(eq(productsTable.id, orderId));
  }
}
`;

const stepsOf = (text: string) => {
  const steps = new Map<string, Extract<OutlineNode, { kind: "step" }>>();
  walkOutline((readFile(PATH, text).elements[0] as IndexedWorkflow).outline, (node) => {
    if (node.kind === "step") steps.set(node.key, node);
  });
  return steps;
};
const atOf = (text: string, key: string) => stepsOf(text).get(key)?.at.from ?? -1;
const databaseOf = (text: string, key: string) => stepsOf(text).get(key)?.database;

/** The text once the edit of the step `key` is made, or why it was refused. */
const apply = (key: string, edit: (at: number) => Edit, text = STOCK) => {
  const result = editWorkflow(PATH, text, edit(atOf(text, key)));
  return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
};
const applied = (key: string, edit: (at: number) => Edit, text = STOCK) => {
  const result = apply(key, edit, text);
  if (typeof result !== "string") throw new Error(result.refused);
  return result;
};

const where =
  (index: number, condition?: Extract<Edit, { kind: "where" }>["condition"]) => (at: number) =>
    ({ kind: "where", at, index, condition }) as const;
const inGroup =
  (group: number, index: number, condition?: Extract<Edit, { kind: "where" }>["condition"]) =>
  (at: number) =>
    ({ kind: "where", at, group, index, condition }) as const;
const holding = (connective: "and" | "or", group?: number) => (at: number) =>
  ({ kind: "connective", at, connective, ...(group === undefined ? {} : { group }) }) as const;
const column = (name: string, value?: { reference: string } | { fixed: string }) => (at: number) =>
  ({ kind: "field", in: "values", at, name, value }) as const;
const noRow = (fail?: { status?: number; message?: string }) => (at: number) =>
  ({ kind: "no-row", at, fail }) as const;

/** The line of the file that holds `piece`. */
const lineWith = (text: string, piece: string) =>
  text
    .split("\n")
    .find((line) => line.includes(piece))
    ?.trim();

describe("the conditions the writer writes", () => {
  it("sets a condition, and adds others in and(…), importing the operators it writes", () => {
    const set = applied(
      "order",
      where(0, { column: "customer_email", operator: "ne", value: { reference: "orderId" } }),
    );
    expect(lineWith(set, ".where(")).toBe(".where(ne(ordersTable.customer_email, orderId))");
    // `eq` is still read by the update: it stays.
    expect(lineWith(set, "drizzle-orm")).toBe('import { eq, ne } from "drizzle-orm";');
    expect(databaseOf(set, "order")?.where).toEqual({
      connective: "and",
      conditions: [
        {
          column: "customer_email",
          operator: "ne",
          value: { kind: "reference", code: "orderId" },
        },
      ],
    });

    const two = applied(
      "order",
      where(1, { column: "total_cents", operator: "gte", value: { fixed: 10 } }),
    );
    expect(lineWith(two, ".where(")).toBe(
      ".where(and(eq(ordersTable.id, orderId), gte(ordersTable.total_cents, 10)))",
    );
    expect(lineWith(two, "drizzle-orm")).toBe('import { and, eq, gte } from "drizzle-orm";');

    const three = applied(
      "order",
      where(2, { column: "status", operator: "eq", value: { expression: '"paid"' } }),
      two,
    );
    expect(lineWith(three, ".where(")).toBe(
      '.where(and(eq(ordersTable.id, orderId), gte(ordersTable.total_cents, 10), eq(ordersTable.status, "paid")))',
    );
    expect(databaseOf(three, "order")?.where).toEqual({
      connective: "and",
      conditions: [
        expect.objectContaining({ column: "id", operator: "eq" }),
        expect.objectContaining({ column: "total_cents", operator: "gte" }),
        expect.objectContaining({ column: "status", operator: "eq" }),
      ],
    });
  });

  it("takes conditions off, and the operators nothing reads any more", () => {
    const two = applied(
      "order",
      where(1, { column: "total_cents", operator: "gte", value: { fixed: 10 } }),
    );
    const three = applied(
      "order",
      where(2, { column: "status", operator: "lt", value: { fixed: 3 } }),
      two,
    );
    const middle = applied("order", where(1), three);
    expect(lineWith(middle, ".where(")).toBe(
      ".where(and(eq(ordersTable.id, orderId), lt(ordersTable.status, 3)))",
    );
    expect(lineWith(middle, "drizzle-orm")).toBe('import { and, eq, lt } from "drizzle-orm";');
    // Two left, one taken off: `and` goes with it.
    const one = applied("order", where(0), middle);
    expect(lineWith(one, ".where(")).toBe(".where(lt(ordersTable.status, 3))");
    expect(lineWith(one, "drizzle-orm")).toBe('import { eq, lt } from "drizzle-orm";');
    // The last of a read: it reads any row, and `where` goes with its line.
    const none = applied("order", where(0), one);
    expect(none).toContain("      .from(ordersTable)\n      .limit(1);");
    expect(lineWith(none, "drizzle-orm")).toBe('import { eq } from "drizzle-orm";');
    expect(databaseOf(none, "order")?.where).toEqual({ connective: "and", conditions: [] });
    // And the first again: after `from`.
    const again = applied(
      "order",
      where(0, { column: "id", operator: "eq", value: { reference: "orderId" } }),
      none,
    );
    expect(again).toContain(".from(ordersTable).where(eq(ordersTable.id, orderId))");
  });

  it("refuses the last condition of an update, an insert's, and conditions written as code", () => {
    expect(apply("mark", where(0))).toEqual({
      refused:
        "Une mise à jour garde au moins une condition : sans elle, elle changerait toutes les lignes de sa table.",
    });
    expect(
      apply("save", where(0, { column: "id", operator: "eq", value: { reference: "email" } })),
    ).toEqual({ refused: "Une insertion n'a pas de condition." });
    const written = STOCK.replace(
      ".where(eq(ordersTable.id, orderId))",
      ".where(sql`${ordersTable.id} = ${orderId}`)",
    );
    expect(apply("order", where(0), written)).toEqual({
      refused: "Ces conditions ne sont pas écrites une par une : modifiez-les dans la vue Code.",
    });
    // A condition the step does not have, a name the method does not have, a column that is no name.
    expect(apply("order", where(3))).toEqual({ refused: "Cette étape n'a pas cette condition." });
    expect(
      apply(
        "order",
        where(0, { column: "id", operator: "eq", value: { reference: "nowhere.order_id" } }),
      ),
    ).toEqual({ refused: "La valeur de id : nowhere n'est pas un nom connu à cet endroit." });
    expect(
      apply(
        "order",
        where(0, { column: "id; drop", operator: "eq", value: { reference: "orderId" } }),
      ),
    ).toEqual({ refused: "« id; drop » n'est pas le nom d'une colonne." });
    // A step that is not a database step: its body does more than one query.
    const more = STOCK.replace(
      "    await this.db.insert(ordersTable)",
      "    console.log(email);\n    await this.db.insert(ordersTable)",
    );
    expect(databaseOf(more, "save")).toBeUndefined();
    expect(apply("save", column("total_cents", { fixed: "0" }), more)).toEqual({
      refused: "Des colonnes à écrire sont celles d'une insertion ou d'une mise à jour.",
    });
  });
});

describe("the comparisons « contient », « est dans » and « est vide » the writer writes", () => {
  it("writes « contient » a text between `%`, its own escaped, or a name in a template", () => {
    const text = applied(
      "order",
      where(0, { column: "customer_email", operator: "ilike", value: { fixed: "50%_off\\" } }),
    );
    expect(lineWith(text, ".where(")).toBe(
      '.where(ilike(ordersTable.customer_email, "%50\\\\%\\\\_off\\\\\\\\%"))',
    );
    // `eq` is still read by the update.
    expect(lineWith(text, "drizzle-orm")).toBe('import { eq, ilike } from "drizzle-orm";');
    expect(databaseOf(text, "order")?.where).toEqual({
      connective: "and",
      conditions: [
        {
          column: "customer_email",
          operator: "ilike",
          value: { kind: "fixed", code: '"50%_off\\\\"', fixed: "50%_off\\" },
        },
      ],
    });
    const named = applied(
      "order",
      where(0, { column: "customer_email", operator: "ilike", value: { reference: "orderId" } }),
    );
    expect(lineWith(named, ".where(")).toBe(
      ".where(ilike(ordersTable.customer_email, `%${orderId}%`))",
    );
    expect(databaseOf(named, "order")?.where).toEqual({
      connective: "and",
      conditions: [
        {
          column: "customer_email",
          operator: "ilike",
          value: { kind: "reference", code: "orderId" },
        },
      ],
    });
  });

  it("writes « est dans » a list, « est vide » and its contrary with no value, importing each", () => {
    const listed = applied(
      "order",
      where(1, {
        column: "status",
        operator: "inArray",
        value: { expression: '["paid", "shipped"]' },
      }),
    );
    expect(lineWith(listed, ".where(")).toBe(
      '.where(and(eq(ordersTable.id, orderId), inArray(ordersTable.status, ["paid", "shipped"])))',
    );
    expect(lineWith(listed, "drizzle-orm")).toBe('import { and, eq, inArray } from "drizzle-orm";');
    // The same condition, now « est vide »: `inArray` goes, nothing reads it any more.
    const empty = applied("order", where(1, { column: "shipped_at", operator: "isNull" }), listed);
    expect(lineWith(empty, ".where(")).toBe(
      ".where(and(eq(ordersTable.id, orderId), isNull(ordersTable.shipped_at)))",
    );
    expect(lineWith(empty, "drizzle-orm")).toBe('import { and, eq, isNull } from "drizzle-orm";');
    expect(databaseOf(empty, "order")?.where).toEqual({
      connective: "and",
      conditions: [
        { column: "id", operator: "eq", value: { kind: "reference", code: "orderId" } },
        { column: "shipped_at", operator: "isNull" },
      ],
    });
    // « N'est pas vide », then back to a value: `isNull`, then `isNotNull`, go.
    const filled = applied(
      "order",
      where(1, { column: "shipped_at", operator: "isNotNull" }),
      empty,
    );
    expect(lineWith(filled, ".where(")).toBe(
      ".where(and(eq(ordersTable.id, orderId), isNotNull(ordersTable.shipped_at)))",
    );
    expect(lineWith(filled, "drizzle-orm")).toBe(
      'import { and, eq, isNotNull } from "drizzle-orm";',
    );
    const back = applied(
      "order",
      where(1, { column: "shipped_at", operator: "eq", value: { reference: "orderId" } }),
      filled,
    );
    expect(lineWith(back, "drizzle-orm")).toBe('import { and, eq } from "drizzle-orm";');
  });

  it("refuses a value « est vide » does not take, one missing, and one of the wrong kind", () => {
    expect(
      apply(
        "order",
        where(0, { column: "shipped_at", operator: "isNull", value: { reference: "orderId" } }),
      ),
    ).toEqual({ refused: "« Est vide » et « n'est pas vide » n'ont pas de valeur." });
    expect(apply("order", where(0, { column: "id", operator: "eq" }))).toEqual({
      refused: "La condition sur id attend sa valeur.",
    });
    expect(
      apply("order", where(0, { column: "total_cents", operator: "ilike", value: { fixed: 5 } })),
    ).toEqual({
      refused: "« Contient » cherche un texte : écrivez-le, ou donnez un nom qui en tient un.",
    });
    expect(
      apply("order", where(0, { column: "status", operator: "inArray", value: { fixed: "paid" } })),
    ).toEqual({
      refused:
        '« Est dans » cherche parmi une liste : ["paid", "shipped"], ou un nom qui en tient une.',
    });
    expect(
      apply("order", where(0, { column: "status", operator: "like" as "eq", value: { fixed: 1 } })),
    ).toEqual({ refused: "like n'est pas une comparaison de l'éditeur." });
  });
});

describe("the groups of conditions the writer writes", () => {
  const paid = { column: "status", operator: "eq", value: { fixed: "paid" } } as const;
  const few = { column: "total_cents", operator: "lt", value: { fixed: 3 } } as const;
  /** The read `order` with a group of two conditions after its first. */
  const GROUPED = STOCK.replace(
    'import { eq } from "drizzle-orm";',
    'import { and, eq, lt, or } from "drizzle-orm";',
  ).replace(
    ".where(eq(ordersTable.id, orderId))",
    '.where(and(eq(ordersTable.id, orderId), or(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3))))',
  );

  it("starts a group the other way, writes its conditions, and changes how each holds", () => {
    const started = applied("order", inGroup(1, 0, paid));
    expect(lineWith(started, ".where(")).toBe(
      '.where(and(eq(ordersTable.id, orderId), or(eq(ordersTable.status, "paid"))))',
    );
    expect(lineWith(started, "drizzle-orm")).toBe('import { and, eq, or } from "drizzle-orm";');
    const two = applied("order", inGroup(1, 1, few), started);
    expect(lineWith(two, ".where(")).toBe(lineWith(GROUPED, ".where("));
    expect(lineWith(two, "drizzle-orm")).toBe('import { and, eq, lt, or } from "drizzle-orm";');
    expect(databaseOf(two, "order")?.where).toEqual({
      connective: "and",
      conditions: [
        expect.objectContaining({ column: "id" }),
        {
          connective: "or",
          conditions: [
            expect.objectContaining({ column: "status", operator: "eq" }),
            expect.objectContaining({ column: "total_cents", operator: "lt" }),
          ],
        },
      ],
    });

    const set = applied("order", inGroup(1, 0, { ...paid, operator: "ne" }), GROUPED);
    expect(lineWith(set, ".where(")).toContain('or(ne(ordersTable.status, "paid"), lt(');
    // `eq` stays: the first condition and the update read it.
    expect(lineWith(set, "drizzle-orm")).toBe('import { and, eq, lt, ne, or } from "drizzle-orm";');

    const both = applied("order", holding("and", 1), GROUPED);
    expect(lineWith(both, ".where(")).toContain(', and(eq(ordersTable.status, "paid"), lt(');
    expect(lineWith(both, "drizzle-orm")).toBe('import { and, eq, lt } from "drizzle-orm";');
    const either = applied("order", holding("or"), GROUPED);
    expect(lineWith(either, ".where(")).toMatch(
      /^\.where\(or\(eq\(ordersTable\.id, orderId\), or\(/,
    );
    expect(databaseOf(either, "order")?.where).toMatchObject({ connective: "or" });
    expect(lineWith(either, "drizzle-orm")).toBe('import { eq, lt, or } from "drizzle-orm";');
    // Already so: nothing to write.
    expect(apply("order", holding("and"), GROUPED)).toBe(GROUPED);
  });

  it("takes a group's conditions off, and the group with its last", () => {
    const one = applied("order", inGroup(1, 0), GROUPED);
    expect(lineWith(one, ".where(")).toBe(
      ".where(and(eq(ordersTable.id, orderId), or(lt(ordersTable.total_cents, 3))))",
    );
    const none = applied("order", inGroup(1, 0), one);
    expect(lineWith(none, ".where(")).toBe(".where(eq(ordersTable.id, orderId))");
    expect(lineWith(none, "drizzle-orm")).toBe('import { eq } from "drizzle-orm";');
    // A whole group by its place among the conditions; the first, and the group holds them all.
    expect(lineWith(applied("order", where(1), GROUPED), ".where(")).toBe(
      ".where(eq(ordersTable.id, orderId))",
    );
    const left = applied("order", where(0), GROUPED);
    expect(lineWith(left, ".where(")).toBe(
      '.where(or(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3)))',
    );
    expect(databaseOf(left, "order")?.where).toMatchObject({
      connective: "or",
      conditions: [{ column: "status" }, { column: "total_cents" }],
    });
  });

  it("refuses a group alone, a group changed as one condition, and what is not there", () => {
    const bare = STOCK.replace("\n      .where(eq(ordersTable.id, orderId))", "");
    expect(apply("order", inGroup(0, 0, paid), bare)).toEqual({
      refused: "Un groupe se met parmi d'autres conditions : ajoutez-en une d'abord.",
    });
    expect(apply("order", where(1, paid), GROUPED)).toEqual({
      refused: "Les conditions d'un groupe se changent une par une.",
    });
    expect(apply("order", inGroup(0, 0, paid), GROUPED)).toEqual({
      refused: "Cette étape n'a pas ce groupe.",
    });
    expect(apply("order", inGroup(1, 3, paid), GROUPED)).toEqual({
      refused: "Cette étape n'a pas cette condition.",
    });
    expect(apply("order", holding("or"))).toEqual({
      refused: "Une condition seule n'est liée à rien : ajoutez-en une autre.",
    });
    expect(
      apply("order", (at) => ({ kind: "connective", at, connective: "xor" as "or" }), GROUPED),
    ).toEqual({
      refused: "xor ne lie pas des conditions : ce sont « et » ou « ou ».",
    });
    // An update whose only condition is in a group keeps it.
    const kept = STOCK.replace(
      'import { eq } from "drizzle-orm";',
      'import { and, eq, or } from "drizzle-orm";',
    ).replace(
      ".where(eq(productsTable.id, orderId))",
      ".where(and(or(eq(productsTable.id, orderId))))",
    );
    expect(apply("mark", inGroup(0, 0), kept)).toEqual({
      refused:
        "Une mise à jour garde au moins une condition : sans elle, elle changerait toutes les lignes de sa table.",
    });
  });
});

describe("the columns the writer writes", () => {
  it("sets, adds and takes off the columns of an insert and an update", () => {
    const set = applied("save", column("total_cents", { fixed: "0" }));
    expect(lineWith(set, ".values(")).toBe(
      'await this.db.insert(ordersTable).values({ customer_email: email, total_cents: "0" });',
    );
    const added = applied("save", column("status", { reference: "email" }));
    expect(lineWith(added, ".values(")).toContain("total_cents: total, status: email })");
    const taken = applied("save", column("customer_email"));
    expect(lineWith(taken, ".values(")).toContain(".values({ total_cents: total })");
    // The shorthand of an update becomes a column with its value.
    const changed = applied("mark", column("status", { fixed: "paid" }));
    expect(lineWith(changed, ".set(")).toContain('.set({ status: "paid" })');
    expect(databaseOf(changed, "mark")?.values).toEqual({
      fields: [{ name: "status", value: { kind: "fixed", code: '"paid"', fixed: "paid" } }],
    });
  });

  it("leaves an insert with no column to the defaults, and keeps an update's last one", () => {
    const one = applied("save", column("customer_email"));
    const none = applied("save", column("total_cents"), one);
    expect(lineWith(none, ".values(")).toContain(".values({})");
    expect(apply("mark", column("status"))).toEqual({
      refused: "Une mise à jour change au moins une colonne.",
    });
    expect(apply("order", column("status", { fixed: "paid" }))).toEqual({
      refused: "Une lecture n'écrit pas de colonne.",
    });
    expect(apply("save", column("total_cents", { reference: "nowhere.total" }))).toEqual({
      refused: "La colonne total_cents : nowhere n'est pas un nom connu à cet endroit.",
    });
    const spread = STOCK.replace(
      ".values({ customer_email: email, total_cents: total })",
      ".values({ ...defaults, total_cents: total })",
    );
    expect(apply("save", column("total_cents", { fixed: "0" }), spread)).toEqual({
      refused:
        "Ces valeurs ne sont pas écrites colonne par colonne : modifiez-les dans la vue Code.",
    });
  });
});

describe("the table the writer changes", () => {
  const table =
    (local: string, columns?: readonly string[], from = "@repo/db") =>
    (at: number) =>
      ({ kind: "table", at, table: { local, from }, name: "orders", columns }) as const;

  it("names the new table where the query reads the old one, and imports it", () => {
    // The old table is read nowhere else: its import becomes the new one's.
    const update = applied("mark", table("ordersTable"));
    expect(lineWith(update, ".update(")).toBe(
      "await this.db.update(ordersTable).set({ status }).where(eq(ordersTable.id, orderId));",
    );
    expect(lineWith(update, '"@repo/db"')).toBe('import { type Db, ordersTable } from "@repo/db";');
    expect(databaseOf(update, "mark")).toMatchObject({
      operation: "update",
      table: { local: "ordersTable", from: "@repo/db" },
    });
    // The old table is still read by another step: both stay imported.
    const insert = applied("save", table("productsTable"));
    expect(lineWith(insert, ".insert(")).toBe(
      "await this.db.insert(productsTable).values({ customer_email: email, total_cents: total });",
    );
    expect(lineWith(insert, '"@repo/db"')).toBe(
      'import { type Db, ordersTable, productsTable } from "@repo/db";',
    );
    // Its conditions too; a table not imported yet is.
    const read = applied("order", table("customersTable"));
    expect(read).toContain(
      "      .from(customersTable)\n      .where(eq(customersTable.id, orderId))\n",
    );
    expect(lineWith(read, '"@repo/db"')).toBe(
      'import { customersTable, type Db, ordersTable, productsTable } from "@repo/db";',
    );
    // A table of the application, from its own file.
    const local = applied("mark", table("auditTable", undefined, "#src/audit/audit.table"));
    expect(lineWith(local, "audit.table")).toBe(
      'import { auditTable } from "#src/audit/audit.table";',
    );
    expect(lineWith(local, '"@repo/db"')).toBe('import { type Db, ordersTable } from "@repo/db";');
    // The same table: nothing to write.
    expect(apply("order", table("ordersTable"))).toBe(STOCK);
  });

  it("refuses a table that lacks a column the query reads or writes, and a name that is not one", () => {
    const orders = ["id", "customer_email", "total_cents"];
    // The update writes `status`, which orders does not have.
    expect(apply("mark", table("ordersTable", orders))).toEqual({
      refused: "La table orders n'a pas la colonne status : retirez-la d'abord de l'étape.",
    });
    expect(lineWith(applied("mark", table("ordersTable", [...orders, "status"])), ".update(")).toBe(
      "await this.db.update(ordersTable).set({ status }).where(eq(ordersTable.id, orderId));",
    );
    // A column its conditions read.
    expect(apply("order", table("productsTable", ["name", "stock"]))).toEqual({
      refused: "La table orders n'a pas la colonne id : retirez-la d'abord de l'étape.",
    });
    expect(apply("order", table("orders table"))).toEqual({
      refused: "« orders table » n'est pas le nom d'une table.",
    });
  });
});

describe("the failure the writer writes when no row comes back", () => {
  it("changes, takes off and adds back the failure of a read", () => {
    const changed = applied("order", noRow({ status: 410 }));
    expect(lineWith(changed, "Unknown order")).toBe(
      'throw new WorkflowError(410, "Unknown order");',
    );
    const taken = applied("order", noRow());
    expect(taken).not.toContain("if (!orderRow)");
    expect(taken).toContain("      .limit(1);\n    return orderRow;");
    // `run` still throws one: the import stays.
    expect(lineWith(taken, "@repo/workflow")).toBe(
      'import { Step, WorkflowError } from "@repo/workflow";',
    );
    expect(databaseOf(taken, "order")?.noRow).toBeUndefined();
    const back = applied("order", noRow({ status: 404, message: "Gone" }), taken);
    expect(back).toContain(
      '      .limit(1);\n    if (!orderRow) {\n      throw new WorkflowError(404, "Gone");\n    }\n    return orderRow;',
    );
    expect(databaseOf(back, "order")?.noRow).toEqual({ status: 404, message: "Gone" });
  });

  it("makes an update give its rows to fail when it changes none, and back", () => {
    const guarded = applied("mark", noRow({ status: 409, message: "Already paid" }));
    expect(guarded).toContain(
      '    const rows = await this.db.update(productsTable).set({ status }).where(eq(productsTable.id, orderId)).returning();\n    if (rows.length === 0) {\n      throw new WorkflowError(409, "Already paid");\n    }\n  }',
    );
    expect(databaseOf(guarded, "mark")).toMatchObject({
      operation: "update",
      noRow: { status: 409, message: "Already paid" },
    });
    // Taken off, nothing reads the rows: the query is awaited alone, its `returning` kept.
    const back = applied("mark", noRow(), guarded);
    expect(back).toContain(
      "    await this.db.update(productsTable).set({ status }).where(eq(productsTable.id, orderId)).returning();\n  }",
    );
    expect(databaseOf(back, "mark")?.noRow).toBeUndefined();
  });

  it("imports WorkflowError when it adds one, and takes it out when nothing throws it any more", () => {
    const quiet = STOCK.replace(
      '    if (order.total_cents > 100) {\n      throw new WorkflowError(402, "Too much");\n    }\n',
      "",
    ).replace(
      '    if (!orderRow) {\n      throw new WorkflowError(404, "Unknown order");\n    }\n',
      "",
    );
    expect(lineWith(quiet, "@repo/workflow")).toContain("WorkflowError");
    const guarded = applied("mark", noRow({ status: 409 }), quiet);
    expect(lineWith(guarded, "throw new")).toBe("throw new WorkflowError(409);");
    const taken = applied("mark", noRow(), guarded);
    expect(lineWith(taken, "@repo/workflow")).toBe('import { Step } from "@repo/workflow";');
  });

  it("refuses an insert, a failure with nothing to write, and a status that is not one", () => {
    expect(apply("save", noRow({ status: 404 }))).toEqual({
      refused: "Une insertion rend toujours sa ligne : elle n'échoue pas faute de ligne.",
    });
    expect(apply("order", noRow({}))).toEqual({
      refused: "Donnez à cet échec un code, un message ou les deux.",
    });
    expect(apply("mark", noRow({ message: "None" }))).toEqual({
      refused: "Un échec faute de ligne a un code : un statut HTTP.",
    });
    expect(apply("order", noRow({ status: 99 }))).toEqual({
      refused: "Le code d'un échec est un statut HTTP, de 100 à 599.",
    });
  });
});

describe("the columns a read keeps (« Champs gardés »)", () => {
  const kept = (columns: readonly string[] | undefined) => (at: number) =>
    ({ kind: "kept", at, columns }) as const;

  it("keeps the columns chosen of its row, on one line or a line each, and all of them again", () => {
    // In their order, each once.
    const two = applied("order", kept(["total_cents", "id", "total_cents"]));
    expect(lineWith(two, ".select(")).toBe(
      ".select({ total_cents: ordersTable.total_cents, id: ordersTable.id })",
    );
    expect(databaseOf(two, "order")).toMatchObject({
      operation: "read",
      kept: ["total_cents", "id"],
      noRow: { status: 404, message: "Unknown order" },
    });
    // Longer than a line, as the formatter writes it.
    const five = ["id", "customer_email", "total_cents", "status", "created_at"];
    const many = applied("order", kept(five), two);
    expect(many).toContain(
      `      .select({
        id: ordersTable.id,
        customer_email: ordersTable.customer_email,
        total_cents: ordersTable.total_cents,
        status: ordersTable.status,
        created_at: ordersTable.created_at,
      })
      .from(ordersTable)
`,
    );
    expect(databaseOf(many, "order")?.kept).toEqual(five);
    expect(apply("order", kept(undefined), many)).toBe(STOCK);
  });

  it("changes the table of the columns kept with the others, and refuses one that lacks one", () => {
    const two = applied("order", kept(["id", "total_cents"]));
    const table = (local: string, columns?: readonly string[]) => (at: number) =>
      ({ kind: "table", at, table: { local, from: "@repo/db" }, name: "carts", columns }) as const;
    expect(lineWith(applied("order", table("cartsTable"), two), ".select(")).toBe(
      ".select({ id: cartsTable.id, total_cents: cartsTable.total_cents })",
    );
    expect(apply("order", table("cartsTable", ["id", "total"]), two)).toEqual({
      refused: "La table carts n'a pas la colonne total_cents : retirez-la d'abord de l'étape.",
    });
  });

  it("refuses a read that keeps nothing, a column that is no name, and a step that is no read", () => {
    expect(apply("order", kept([]))).toEqual({ refused: "Une lecture garde au moins un champ." });
    expect(apply("order", kept(["total cents"]))).toEqual({
      refused: "« total cents » n'est pas le nom d'une colonne.",
    });
    expect(apply("mark", kept(["id"]))).toEqual({
      refused:
        "Les champs gardés sont ceux d'une lecture, ou d'une écriture qui rend ses lignes (returning).",
    });
  });
});

describe("the columns a write gives back (« Champs rendus », returning)", () => {
  const kept = (columns: readonly string[] | undefined) => (at: number) =>
    ({ kind: "kept", at, columns }) as const;
  const RETURNED = STOCK.split(
    "await this.db.update(productsTable).set({ status }).where(eq(productsTable.id, orderId));",
  ).join(
    "const [markRow] = await this.db.update(productsTable).set({ status }).where(eq(productsTable.id, orderId)).returning();\n    return markRow;",
  );

  it("reads all of them, those named, or its code, and nothing for a write that gives none back", () => {
    expect(databaseOf(RETURNED, "mark")).toMatchObject({ operation: "update", returned: "all" });
    expect(databaseOf(STOCK, "mark")).not.toHaveProperty("returned");
    const named = RETURNED.split(".returning()").join(".returning({ id: productsTable.id })");
    expect(databaseOf(named, "mark")?.returned).toEqual(["id"]);
    const renamed = RETURNED.split(".returning()").join(".returning({ key: productsTable.id })");
    expect(databaseOf(renamed, "mark")?.returned).toEqual({ code: "{ key: productsTable.id }" });
  });

  it("gives back the columns chosen in its returning, and all of them again", () => {
    const two = applied("mark", kept(["status", "id"]), RETURNED);
    // Longer than its line, a column a line, as the formatter writes them.
    expect(two).toMatch(
      /\.returning\(\{\s+status: productsTable\.status,\s+id: productsTable\.id,\s+\}\)/,
    );
    expect(databaseOf(two, "mark")?.returned).toEqual(["status", "id"]);
    const all = applied("mark", kept(undefined), two);
    expect(all).toContain(".returning()");
    expect(databaseOf(all, "mark")?.returned).toBe("all");
  });

  it("refuses a write that gives nothing back, and one that would give no column", () => {
    expect(apply("mark", kept(["id"]))).toEqual({
      refused:
        "Les champs gardés sont ceux d'une lecture, ou d'une écriture qui rend ses lignes (returning).",
    });
    expect(apply("mark", kept([]), RETURNED)).toEqual({
      refused: "Une écriture rend au moins un champ.",
    });
  });
});

describe("the code of a step written as a method (« Formulaire | Code »)", () => {
  const method = (code: string) => (at: number) => ({ kind: "method", at, code }) as const;
  const methodOf = (text: string, key: string) => stepsOf(text).get(key)!.method!;

  it("shows the statements of its method without their indentation, and writes them back as they were", () => {
    const shown = methodCode(STOCK, methodOf(STOCK, "order"));
    expect(shown).toBe(`const [orderRow] = await this.db
  .select()
  .from(ordersTable)
  .where(eq(ordersTable.id, orderId))
  .limit(1);
if (!orderRow) {
  throw new WorkflowError(404, "Unknown order");
}
return orderRow;`);
    expect(applied("order", method(shown!))).toBe(STOCK);
    // A method that is not there any more has no code to show.
    expect(methodCode(STOCK, { from: 0, to: 0, line: 1, endLine: 1 })).toBeUndefined();
  });

  it("writes the code typed in the body of the method, read again as a query or as code", () => {
    // Still one query: the drawer reads it as « Mettre à jour » again.
    const query = applied(
      "mark",
      method(
        "const rows = await this.db\n  .update(productsTable)\n  .set({ status })\n  .where(eq(productsTable.id, orderId))\n  .returning();\nreturn rows;",
      ),
    );
    expect(query).toContain(
      "  async mark(orderId: string, status: Status) {\n    const rows = await this.db\n      .update(productsTable)\n      .set({ status })\n      .where(eq(productsTable.id, orderId))\n      .returning();\n    return rows;\n  }\n",
    );
    expect(databaseOf(query, "mark")).toMatchObject({ operation: "update" });
    // Code the reader knows as no query: the step stays, its code is what was typed.
    const code = applied("mark", method("console.log(orderId, status);"));
    expect(code).toContain(
      "  async mark(orderId: string, status: Status) {\n    console.log(orderId, status);\n  }\n",
    );
    expect(databaseOf(code, "mark")).toBeUndefined();
    // Its decorator stays: still a transaction.
    expect(stepsOf(code).get("mark")).toMatchObject({ kind: "step", does: "transaction" });
    // An empty method takes its code at one level more than itself.
    const empty = code.replace("{\n    console.log(orderId, status);\n  }", "{}");
    expect(applied("mark", method("return status;"), empty)).toContain(
      "  async mark(orderId: string, status: Status) {\n    return status;\n  }\n",
    );
  });

  it("refuses empty code, code that leaves its method, and a part that is no step", () => {
    expect(apply("order", method(" \n "))).toEqual({
      refused: "Le code d'une étape ne peut pas être vide : supprimez-la.",
    });
    expect(apply("order", method("return 1;\n}\nfunction more() {"))).toEqual({
      refused: "Ce code sort de sa méthode (une accolade la ferme) : écrivez-le dans la vue Code.",
    });
    expect(apply("order", method("return ;;("))).toEqual({
      refused: "Ce code ne se lit pas : corrigez-le, ou écrivez-le dans la vue Code.",
    });
    let check = -1;
    walkOutline((readFile(PATH, STOCK).elements[0] as IndexedWorkflow).outline, (node) => {
      if (node.kind === "if") check = node.at.from;
    });
    expect(editWorkflow(PATH, STOCK, method("return 1;")(check))).toEqual({
      refused: "Cette partie n'est pas une étape.",
    });
  });
});

describe("a database step the writer adds (V3-ajouter-etape, « Données »)", () => {
  const orders = { local: "ordersTable", from: "@repo/db" };
  const step = (does: "read" | "insert" | "update", name: string, table = orders): NewPart => ({
    kind: "step",
    name,
    does,
    table,
  });
  /** The text once `part` is added after the step `key`, or why it was refused. */
  const add = (part: NewPart, key: string, text = STOCK) => {
    const result = editWorkflow(PATH, text, {
      kind: "insert",
      place: { after: atOf(text, key) },
      part,
    });
    return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
  };
  const added = (part: NewPart, key: string, text = STOCK) => {
    const result = add(part, key, text);
    if (typeof result !== "string") throw new Error(result.refused);
    return result;
  };

  it("adds a read, an insert and an update of a table, read again as such", () => {
    // A read keeps its row under its name, for the steps after it.
    const read = added(step("read", "row", { local: "productsTable", from: "@repo/db" }), "mark");
    expect(read).toContain(
      '    await this.mark(order.id, "paid");\n    const row = await this.row();\n',
    );
    expect(read).toContain(
      "  @Step()\n  async row() {\n    const [row] = await this.db.select().from(productsTable).limit(1);\n    return row ?? null;\n  }\n}\n",
    );
    expect(databaseOf(read, "row")).toMatchObject({
      operation: "read",
      table: { local: "productsTable" },
      where: { conditions: [] },
    });
    // A table the file does not import yet is imported with the others of its package.
    const insert = added(
      step("insert", "insertRow", { local: "customersTable", from: "@repo/db" }),
      "mark",
    );
    expect(insert).toContain("    await this.insertRow();\n");
    // A write in the transaction of its step, as the generator writes it: the check of the file
    // warned of the code the editor had just written (test of 2026-12-13).
    expect(insert).toContain(
      "  @Step({ transactional: true })\n  async insertRow() {\n    await this.db.insert(customersTable).values({});\n",
    );
    expect(lineWith(insert, '"@repo/db"')).toBe(
      'import { customersTable, type Db, ordersTable, productsTable } from "@repo/db";',
    );
    expect(databaseOf(insert, "insertRow")).toMatchObject({ operation: "insert" });
    // An update with no condition and no column yet: Drizzle sets nothing, and refuses to.
    const update = added(step("update", "updateRows"), "mark");
    expect(update).toContain(
      "  @Step({ transactional: true })\n  async updateRows() {\n    await this.db.update(ordersTable).set({});\n",
    );
    expect(databaseOf(update, "updateRows")).toMatchObject({
      operation: "update",
      where: { conditions: [] },
    });
  });

  it("injects the database in a class that has none, in a constructor added or its own", () => {
    const PLAIN = `import { Step } from "@repo/workflow";

import { Workflow } from "#src/workflows/workflow.decorator";

@Workflow({ slug: "plain", name: "Plain", version: 1, trigger: { type: "manual" } })
export class PlainWorkflow {
  async run() {
    await this.note();
  }

  @Step()
  async note() {}
}
`;
    expect(added(step("read", "row"), "note", PLAIN)).toBe(`import { Inject } from "@nestjs/common";
import { type Db, ordersTable } from "@repo/db";
import { Step } from "@repo/workflow";

import { Workflow } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

@Workflow({ slug: "plain", name: "Plain", version: 1, trigger: { type: "manual" } })
export class PlainWorkflow {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run() {
    await this.note();
    const row = await this.row();
  }

  @Step()
  async note() {}

  @Step()
  async row() {
    const [row] = await this.db.select().from(ordersTable).limit(1);
    return row ?? null;
  }
}
`);
    // Its own constructor takes one more parameter.
    const injected = PLAIN.replace(
      "  async run() {",
      "  constructor(private readonly invoices: Invoices) {}\n\n  async run() {",
    );
    const written = added(step("insert", "insertRow"), "note", injected);
    expect(written).toContain(
      "  constructor(private readonly invoices: Invoices, @Inject(WORKFLOW_DB) private readonly db: Db) {}\n",
    );
    expect(databaseOf(written, "insertRow")).toMatchObject({ operation: "insert" });
  });

  it("refuses a read whose name run has, a table that is no name, and a field db of another type", () => {
    // `input` is no method: what refuses it is run, which has it.
    expect(add(step("read", "input"), "mark")).toEqual({
      refused: "run a déjà une variable input.",
    });
    expect(
      add(step("insert", "insertRow", { local: "orders table", from: "@repo/db" }), "mark"),
    ).toEqual({
      refused: "« orders table » n'est pas le nom d'une table.",
    });
    const other = STOCK.replace("private readonly db: Db", "private readonly db: Other");
    expect(add(step("insert", "insertRow"), "order", other)).toEqual({
      refused: "La classe a déjà un champ db : ajoutez l'étape dans la vue Code.",
    });
  });
});

describe("the names a database step is given from run (test of 2026-12-13, J13)", () => {
  const HOURS_PATH = "apps/api/src/chantiers/saisir-des-heures.workflow.ts";
  // What « Nouveau workflow » and « Lire une ligne » write: run takes no input yet.
  const HOURS = `import { Inject } from "@nestjs/common";
import { type Db, heuresTable, jardiniersTable } from "@repo/db";
import { Step } from "@repo/workflow";
import { z } from "zod";

import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

export const saisirDesHeuresInput = z.object({ jardinier_id: z.uuid(), heures: z.number() });
type Input = z.output<typeof saisirDesHeuresInput>;

@Workflow({
  slug: "saisir-des-heures",
  trigger: { type: "http", method: "POST", path: "/heures" },
  input: saisirDesHeuresInput,
})
export class SaisirDesHeuresWorkflow implements WorkflowRun<Input> {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run() {
    const jardinier = await this.jardinier();
    await this.heures();
  }

  @Step()
  async jardinier() {
    const [row] = await this.db.select().from(jardiniersTable).limit(1);
    return row ?? null;
  }

  @Step({ transactional: true })
  async heures() {
    await this.db.insert(heuresTable).values({});
  }
}
`;
  const at = (text: string, key: string) => {
    let found = -1;
    walkOutline((readFile(HOURS_PATH, text).elements[0] as IndexedWorkflow).outline, (node) => {
      if (node.kind === "step" && node.key === key) found = node.at.from;
    });
    return found;
  };
  const edit = (key: string, made: (at: number) => Edit, text = HOURS) => {
    const result = editWorkflow(HOURS_PATH, text, made(at(text, key)));
    return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
  };
  const edited = (key: string, made: (at: number) => Edit, text = HOURS) => {
    const result = edit(key, made, text);
    if (typeof result !== "string") throw new Error(result.refused);
    return result;
  };
  const RESULT = 'Awaited<ReturnType<SaisirDesHeuresWorkflow["jardinier"]>>';

  it("passes the input to the method of the step, and gives run its input when it has none", () => {
    const read = edited(
      "jardinier",
      where(0, { column: "id", operator: "eq", value: { reference: "input.jardinier_id" } }),
    );
    expect(read).toContain(
      "  async run(input: Input) {\n    const jardinier = await this.jardinier(input);\n",
    );
    expect(read).toContain("  async jardinier(input: Input) {\n");
    expect(read).toContain(
      ".from(jardiniersTable).where(eq(jardiniersTable.id, input.jardinier_id))",
    );
    const step = (readFile(HOURS_PATH, read).elements[0] as IndexedWorkflow).outline[0];
    expect(step).toMatchObject({
      kind: "step",
      database: {
        where: { conditions: [{ column: "id", value: { code: "input.jardinier_id" } }] },
      },
    });
    // Once given, the input is the method's: a second condition passes nothing more.
    const again = edited(
      "jardinier",
      where(1, { column: "actif", operator: "eq", value: { reference: "input.heures" } }),
      read,
    );
    expect(again).toContain(
      "  async run(input: Input) {\n    const jardinier = await this.jardinier(input);\n",
    );
    expect(again).toContain("  async jardinier(input: Input) {\n");
  });

  it("passes what an earlier step gives, typed by its method, and several names in one value", () => {
    const one = edited("heures", column("jardinier_id", { reference: "jardinier.id" }));
    expect(one).toContain("    await this.heures(jardinier);\n");
    expect(one).toContain(`  async heures(jardinier: ${RESULT}) {\n`);
    expect(one).toContain(".values({ jardinier_id: jardinier.id })");
    // Run takes no input still: nothing read it.
    expect(one).toContain("  async run() {\n");
    const two = edited(
      "heures",
      (at) => ({
        kind: "field",
        in: "values",
        at,
        name: "cout",
        value: { expression: "input.heures * jardinier.taux_horaire" },
      }),
      one,
    );
    expect(two).toContain("  async run(input: Input) {\n");
    expect(two).toContain("    await this.heures(jardinier, input);\n");
    expect(two).toContain(`  async heures(jardinier: ${RESULT}, input: Input) {\n`);
    expect(two).toContain("cout: input.heures * jardinier.taux_horaire");
    // A name of the code that is no name of run (a global) is passed nothing.
    const global = edited("heures", (at) => ({
      kind: "field",
      in: "values",
      at,
      name: "jour",
      value: { expression: "new Date()" },
    }));
    expect(global).toContain("  async heures() {\n");
  });

  it("refuses a name it cannot pass: untyped, one the method declares, a step called twice", () => {
    const untyped = HOURS.replace(
      "    await this.heures();",
      "    const total = 2 + 2;\n    await this.heures();",
    );
    expect(edit("heures", column("heures", { reference: "total" }), untyped)).toEqual({
      refused:
        "La colonne heures : total n'a pas de type écrit, l'étape ne peut pas le recevoir : passez-le-lui dans la vue Code.",
    });
    // The read's own row has the name of the step before: the method cannot take both.
    const named = HOURS.replace(
      "const jardinier = await this.jardinier();",
      "const row = await this.jardinier();\n    const other = await this.other();",
    ).replace(
      "  @Step({ transactional: true })",
      "  @Step()\n  async other() {\n    const [row] = await this.db.select().from(jardiniersTable).limit(1);\n    return row ?? null;\n  }\n\n  @Step({ transactional: true })",
    );
    expect(
      edit(
        "other",
        where(0, { column: "id", operator: "eq", value: { reference: "row.id" } }),
        named,
      ),
    ).toEqual({
      refused:
        "La valeur de id : la méthode other a déjà un nom row, l'étape ne peut pas le recevoir : passez-le-lui dans la vue Code.",
    });
    const twice = HOURS.replace(
      "    await this.heures();",
      "    await this.heures();\n    await this.heures();",
    );
    expect(edit("heures", column("jardinier_id", { reference: "jardinier.id" }), twice)).toEqual({
      refused:
        "La colonne jardinier_id : la méthode heures est appelée à plusieurs endroits : passez-lui jardinier dans la vue Code.",
    });
  });
});

describe("rows read together, and rows deleted, as the writer writes them (test of 2026-12-13, J16)", () => {
  const orders = { local: "ordersTable", from: "@repo/db" };
  /** The text once `part` is added after the step `mark`, or why it was refused. */
  const add = (part: NewPart, text = STOCK) => {
    const result = editWorkflow(PATH, text, {
      kind: "insert",
      place: { after: atOf(text, "mark") },
      part,
    });
    return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
  };
  const added = (part: NewPart, text = STOCK) => {
    const result = add(part, text);
    if (typeof result !== "string") throw new Error(result.refused);
    return result;
  };
  const LISTED = added({ kind: "step", name: "hours", does: "list", table: orders });
  const DELETING = added({
    kind: "step",
    name: "removeOrders",
    does: "delete",
    table: orders,
    key: "id",
  });
  const limit = (count: number | undefined) => (at: number) =>
    ({ kind: "limit", at, limit: count }) as const;

  it("adds a read of rows, kept under its name, a hundred at most", () => {
    expect(LISTED).toContain(
      '    await this.mark(order.id, "paid");\n    const hours = await this.hours();\n',
    );
    expect(LISTED).toContain(
      "  @Step()\n  async hours() {\n    const rows = await this.db.select().from(ordersTable).limit(100);\n    return rows;\n  }\n}\n",
    );
    expect(databaseOf(LISTED, "hours")).toMatchObject({
      operation: "list",
      table: orders,
      where: { conditions: [] },
      limit: 100,
    });
  });

  it("adds a delete in its transaction that deletes no row before its condition is changed", () => {
    expect(DELETING).toContain("    await this.removeOrders();\n");
    expect(DELETING).toContain(
      "  @Step({ transactional: true })\n  async removeOrders() {\n    await this.db.delete(ordersTable).where(inArray(ordersTable.id, []));\n  }\n}\n",
    );
    expect(lineWith(DELETING, '"drizzle-orm"')).toBe('import { eq, inArray } from "drizzle-orm";');
    expect(databaseOf(DELETING, "removeOrders")).toMatchObject({
      operation: "delete",
      where: {
        conditions: [{ column: "id", operator: "inArray", value: { code: "[]" } }],
      },
    });
    // Its condition changed, then the one before taken off.
    const byId = applied(
      "removeOrders",
      where(0, { column: "id", operator: "eq", value: { reference: "order.id" } }),
      DELETING,
    );
    expect(lineWith(byId, "delete(")).toBe(
      "await this.db.delete(ordersTable).where(eq(ordersTable.id, order.id));",
    );
    expect(lineWith(byId, '"drizzle-orm"')).toBe('import { eq } from "drizzle-orm";');
  });

  it("refuses a delete with no column to start on, or one that is no name, its last condition, and a column written", () => {
    expect(add({ kind: "step", name: "removeOrders", does: "delete", table: orders })).toEqual({
      refused: "Une suppression commence par une condition sur une colonne de sa table.",
    });
    expect(
      add({ kind: "step", name: "removeOrders", does: "delete", table: orders, key: "order id" }),
    ).toEqual({ refused: "« order id » n'est pas le nom d'une colonne." });
    expect(apply("removeOrders", where(0), DELETING)).toEqual({
      refused:
        "Une suppression garde au moins une condition : sans elle, elle supprimerait toutes les lignes de sa table.",
    });
    // Neither writes a column.
    expect(apply("hours", column("status", { fixed: "paid" }), LISTED)).toEqual({
      refused: "Une lecture n'écrit pas de colonne.",
    });
    expect(apply("removeOrders", column("status", { fixed: "paid" }), DELETING)).toEqual({
      refused: "Une suppression n'écrit pas de colonne.",
    });
  });

  it("changes how many rows a read of rows gives at most, all of them without a limit", () => {
    const twenty = applied("hours", limit(20), LISTED);
    expect(lineWith(twenty, "const rows =")).toBe(
      "const rows = await this.db.select().from(ordersTable).limit(20);",
    );
    const all = applied("hours", limit(undefined), twenty);
    expect(lineWith(all, "const rows =")).toBe(
      "const rows = await this.db.select().from(ordersTable);",
    );
    expect(databaseOf(all, "hours")).toEqual(
      expect.not.objectContaining({ limit: expect.anything() }),
    );
    // Given again, after its conditions.
    const filtered = applied(
      "hours",
      where(0, { column: "status", operator: "eq", value: { fixed: "paid" } }),
      all,
    );
    const fifty = applied("hours", limit(50), filtered);
    expect(lineWith(fifty, "const rows =")).toBe(
      'const rows = await this.db.select().from(ordersTable).where(eq(ordersTable.status, "paid")).limit(50);',
    );
    expect(databaseOf(fifty, "hours")).toMatchObject({ operation: "list", limit: 50 });
  });

  it("refuses a limit that is no whole number above 0, and one of a step that reads no rows", () => {
    for (const count of [0, -3, 1.5, Number.NaN]) {
      expect(apply("hours", limit(count), LISTED)).toEqual({
        refused: "Le nombre de lignes est un entier, 1 au moins.",
      });
    }
    expect(apply("order", limit(10))).toEqual({
      refused: "Un nombre de lignes est celui d'une lecture de lignes.",
    });
  });

  it("keeps the columns chosen of each row, and fails when no row comes back or none is deleted", () => {
    // A column a line: on one, the line would be too long, as the formatter writes it.
    const kept = applied(
      "hours",
      (at) => ({ kind: "kept", at, columns: ["id", "status"] }),
      LISTED,
    );
    expect(kept).toContain(
      "    const rows = await this.db.select({\n      id: ordersTable.id,\n      status: ordersTable.status,\n    }).from(ordersTable).limit(100);",
    );
    expect(databaseOf(kept, "hours")).toMatchObject({ operation: "list", kept: ["id", "status"] });
    const none = applied("hours", noRow({ status: 404, message: "Aucune heure" }), LISTED);
    expect(none).toContain(
      '.limit(100);\n    if (rows.length === 0) {\n      throw new WorkflowError(404, "Aucune heure");\n    }\n    return rows;',
    );
    expect(databaseOf(none, "hours")?.noRow).toEqual({ status: 404, message: "Aucune heure" });
    // A delete gives back the rows it deletes, to fail when there are none.
    const deleted = applied("removeOrders", noRow({ status: 404 }), DELETING);
    expect(deleted).toContain(
      "    const rows = await this.db.delete(ordersTable).where(inArray(ordersTable.id, [])).returning();\n    if (rows.length === 0) {\n      throw new WorkflowError(404);\n    }\n",
    );
    expect(databaseOf(deleted, "removeOrders")).toMatchObject({
      operation: "delete",
      noRow: { status: 404 },
    });
  });

  it("names another table in a read of rows and in a delete", () => {
    const products = { local: "productsTable", from: "@repo/db" };
    const table = (at: number) => ({ kind: "table", at, table: products }) as const;
    expect(lineWith(applied("hours", table, LISTED), "const rows =")).toBe(
      "const rows = await this.db.select().from(productsTable).limit(100);",
    );
    expect(lineWith(applied("removeOrders", table, DELETING), "delete(")).toBe(
      "await this.db.delete(productsTable).where(inArray(productsTable.id, []));",
    );
  });
});

describe("rows counted, and a column totalled, as the writer writes them (test of 2026-12-13, J16)", () => {
  const orders = { local: "ordersTable", from: "@repo/db" };
  const add = (part: NewPart, text = STOCK) => {
    const result = editWorkflow(PATH, text, {
      kind: "insert",
      place: { after: atOf(text, "mark") },
      part,
    });
    return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
  };
  const added = (part: NewPart, text = STOCK) => {
    const result = add(part, text);
    if (typeof result !== "string") throw new Error(result.refused);
    return result;
  };
  const COUNTED = added({ kind: "step", name: "countRows", does: "count", table: orders });
  const TOTALLED = added({
    kind: "step",
    name: "total",
    does: "sum",
    table: orders,
    column: "total_cents",
  });
  const summed = (column: string) => (at: number) => ({ kind: "summed", at, column }) as const;

  it("adds a count of rows, kept under its name, 0 when no row is there", () => {
    expect(COUNTED).toContain(
      '    await this.mark(order.id, "paid");\n    const countRows = await this.countRows();\n',
    );
    expect(COUNTED).toContain(
      "  @Step()\n  async countRows() {\n    const [row] = await this.db.select({ count: count() }).from(ordersTable);\n    return row?.count ?? 0;\n  }\n}\n",
    );
    expect(lineWith(COUNTED, '"drizzle-orm"')).toBe('import { count, eq } from "drizzle-orm";');
    expect(databaseOf(COUNTED, "countRows")).toMatchObject({
      operation: "count",
      table: orders,
      where: { conditions: [] },
    });
  });

  it("adds a total of a column, as a number, 0 when no row is there", () => {
    expect(TOTALLED).toContain("    const total = await this.total();\n");
    expect(TOTALLED).toContain(
      "  @Step()\n  async total() {\n    const [row] = await this.db\n      .select({ total: sum(ordersTable.total_cents).mapWith(Number) })\n      .from(ordersTable);\n    return row?.total ?? 0;\n  }\n}\n",
    );
    expect(lineWith(TOTALLED, '"drizzle-orm"')).toBe('import { eq, sum } from "drizzle-orm";');
    expect(databaseOf(TOTALLED, "total")).toMatchObject({
      operation: "sum",
      summed: "total_cents",
    });
  });

  it("gives a count or a total its conditions, another column to total, and another table", () => {
    const paid = applied(
      "countRows",
      where(0, { column: "status", operator: "eq", value: { fixed: "paid" } }),
      COUNTED,
    );
    expect(lineWith(paid, "const [row] =")).toBe(
      'const [row] = await this.db.select({ count: count() }).from(ordersTable).where(eq(ordersTable.status, "paid"));',
    );
    expect(databaseOf(paid, "countRows")).toMatchObject({
      operation: "count",
      where: { conditions: [{ column: "status", operator: "eq" }] },
    });
    const other = applied("total", summed("quantity"), TOTALLED);
    expect(other).toContain(".select({ total: sum(ordersTable.quantity).mapWith(Number) })");
    expect(databaseOf(other, "total")).toMatchObject({ operation: "sum", summed: "quantity" });
    const products = applied(
      "total",
      (at) => ({ kind: "table", at, table: { local: "productsTable", from: "@repo/db" } }),
      other,
    );
    expect(products).toContain(".select({ total: sum(productsTable.quantity).mapWith(Number) })");
  });

  it("refuses a total with no column or one that is no name, a column to total of a count, and what a count does not do", () => {
    expect(add({ kind: "step", name: "total", does: "sum", table: orders, column: "" })).toEqual({
      refused: "Un total additionne une colonne de sa table.",
    });
    expect(
      add({ kind: "step", name: "total", does: "sum", table: orders, column: "total cents" }),
    ).toEqual({ refused: "« total cents » n'est pas le nom d'une colonne." });
    expect(apply("total", summed("total cents"), TOTALLED)).toEqual({
      refused: "« total cents » n'est pas le nom d'une colonne.",
    });
    expect(apply("countRows", summed("total_cents"), COUNTED)).toEqual({
      refused: "Une colonne additionnée est celle d'un total.",
    });
    // A count or a total always gives a number: no failure for want of a row, no column written,
    // no columns kept, no limit.
    expect(apply("countRows", noRow({ status: 404 }), COUNTED)).toEqual({
      refused: "Un compte ou un total rend toujours un nombre : il n'échoue pas faute de ligne.",
    });
    expect(apply("total", column("status", { fixed: "paid" }), TOTALLED)).toEqual({
      refused: "Un compte ou un total n'écrit pas de colonne.",
    });
    expect(apply("total", (at) => ({ kind: "kept", at, columns: ["id"] }), TOTALLED)).toEqual({
      refused:
        "Les champs gardés sont ceux d'une lecture, ou d'une écriture qui rend ses lignes (returning).",
    });
  });
});
