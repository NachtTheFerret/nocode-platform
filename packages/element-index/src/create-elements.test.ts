// A new event, function or table written in the project (V3-nouvel-element): the file of each in
// the folder of its kind, and its module told of it, an event declared to the engine through
// `WorkflowsModule.forFeature`, a function in the providers; a table exported by the schema that
// drizzle-kit reads. What is written reads again as asked.
import { describe, expect, it } from "vitest";

import {
  checkNewEvent,
  checkNewFunction,
  checkNewTable,
  createEvent,
  createFunction,
  createTable,
  eventNameOf,
  eventPathOf,
  functionPathOf,
  type NewEvent,
  type NewColumn,
  type NewTable,
  SCHEMA_PATH,
  tablePathOf,
  tableReferenceOf,
} from "./create-elements";
import type { WrittenFile } from "./create-workflow";
import { readFile } from "./read-file";
import type { IndexedEvent, IndexedFunction, IndexedTable } from "./types";

const ORDERS = "apps/api/src/orders/orders.module.ts";

const ordersModule = `import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],
  providers: [
    CheckoutWorkflow,
  ],
})
export class OrdersModule {}
`;

const shipped = (fields: NewEvent["fields"] = []): NewEvent => ({
  folder: "apps/api/src/orders",
  name: "order.shipped",
  fields,
});

/** The files written, each by its path; refused, the reason. */
function written(creation: { files: WrittenFile[] } | { refused: string }) {
  if ("refused" in creation) throw new Error(creation.refused);
  return new Map(creation.files.map((file) => [file.path, file]));
}

describe("a new event", () => {
  it("goes in the events folder of the one chosen, its payload in its fields, its module declaring it", () => {
    const event = shipped([
      { name: "order_id", type: "uuid" },
      { name: "parcels", type: "int" },
      { name: "carrier", type: "string" },
    ]);
    const files = written(createEvent(event, { path: ORDERS, text: ordersModule }));

    const path = "apps/api/src/orders/events/order-shipped.event.ts";
    expect(eventPathOf(event)).toBe(path);
    expect([...files.keys()]).toEqual([path, ORDERS]);
    expect(files.get(path)?.added).toBe(true);
    expect(files.get(ORDERS)?.added).toBe(false);

    const read = readFile(path, files.get(path)!.text);
    expect(read.problems).toEqual([]);
    const [declared] = read.elements as IndexedEvent[];
    expect(declared).toMatchObject({
      kind: "event",
      name: "order.shipped",
      declaredAs: "orderShippedEvent",
      fields: ["order_id", "parcels", "carrier"],
    });
    expect(declared?.schema?.fields).toMatchObject([
      { name: "order_id", type: "text", format: "uuid" },
      { name: "parcels", type: "number", int: true },
      { name: "carrier", type: "text" },
    ]);

    expect(files.get(ORDERS)?.text).toBe(`import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { orderShippedEvent } from "#src/orders/events/order-shipped.event";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent, orderShippedEvent] })],
  providers: [
    CheckoutWorkflow,
  ],
})
export class OrdersModule {}
`);
  });

  // « Commande créée » gave the file `events/Commande créée.event.ts`, refused on Créer only
  // (test of 2026-12-13): the dialog takes a label and draws the name from it.
  // A new event's payload took six types, an input others: no day, no list of choices (test of
  // 2026-12-13, J15).
  it("writes a day, a list of choices and an object in its payload, as an input has them (J15)", () => {
    const event = shipped([
      { name: "jour", type: "date" },
      { name: "statut", type: "enum", values: ["prévu", "fait"] },
      { name: "adresse", type: "object" },
    ]);
    expect(checkNewEvent(event)).toBe(undefined);
    const files = written(createEvent(event, { path: ORDERS, text: ordersModule }));
    const path = "apps/api/src/orders/events/order-shipped.event.ts";
    expect(files.get(path)?.text).toContain(
      'z.object({ jour: z.iso.date(), statut: z.enum(["prévu", "fait"]), adresse: z.object({}) })',
    );
    expect(readFile(path, files.get(path)!.text).problems).toEqual([]);

    // A list of choices has values, each once, as a column's.
    expect(checkNewEvent(shipped([{ name: "statut", type: "enum" }]))).toBe(
      "The list of choices statut has no value.",
    );
    expect(checkNewEvent(shipped([{ name: "statut", type: "enum", values: ["a", "a"] }]))).toBe(
      "The list of choices statut has the value a twice.",
    );
  });

  it("draws its name from its label, and writes the label as its description", () => {
    expect(eventNameOf("Commande créée")).toBe("commande.creee");
    expect(eventNameOf("  Paiement reçu — carte  ")).toBe("paiement.recu.carte");
    expect(eventNameOf("Lot 2 expédié")).toBe("lot_2.expedie");
    expect(eventNameOf("2 colis")).toBe("colis");
    expect(eventNameOf("Œuvre de cœur")).toBe("oeuvre.de.coeur");
    expect(checkNewEvent({ ...shipped(), name: eventNameOf("Lot 2 expédié") })).toBe(undefined);

    const event = { ...shipped(), description: "Commande expédiée" };
    const files = written(createEvent(event, { path: ORDERS, text: ordersModule }));
    const path = "apps/api/src/orders/events/order-shipped.event.ts";
    expect(files.get(path)?.text).toContain(
      'defineEvent("order.shipped", z.object({}), { description: "Commande expédiée" });',
    );
    const [declared] = readFile(path, files.get(path)!.text).elements as IndexedEvent[];
    expect(declared).toMatchObject({ name: "order.shipped", description: "Commande expédiée" });
  });

  it("stays in a folder named events, and takes a payload with no field", () => {
    const event = { ...shipped(), folder: "apps/api/src/orders/events" };
    const files = written(createEvent(event, { path: ORDERS, text: ordersModule }));
    const path = "apps/api/src/orders/events/order-shipped.event.ts";

    expect([...files.keys()]).toContain(path);
    const [declared] = readFile(path, files.get(path)!.text).elements as IndexedEvent[];
    expect(declared).toMatchObject({ name: "order.shipped", fields: [] });
  });

  it("makes the imports of a module that has none, the engine told of the event", () => {
    const module = `import { Module } from "@nestjs/common";

import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";

@Module({
  providers: [CheckoutWorkflow],
})
export class OrdersModule {}
`;
    const files = written(createEvent(shipped(), { path: ORDERS, text: module }));

    expect(files.get(ORDERS)?.text).toBe(`import { Module } from "@nestjs/common";

import { orderShippedEvent } from "#src/orders/events/order-shipped.event";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderShippedEvent] })],
  providers: [CheckoutWorkflow],
})
export class OrdersModule {}
`);
  });

  it("adds the declaration to imports that hold other modules only", () => {
    const module = `import { Module } from "@nestjs/common";

import { BillingModule } from "#src/billing/billing.module";

@Module({ imports: [BillingModule] })
export class OrdersModule {}
`;
    const files = written(createEvent(shipped(), { path: ORDERS, text: module }));

    expect(files.get(ORDERS)?.text).toContain(
      "@Module({ imports: [BillingModule, WorkflowsModule.forFeature({ events: [orderShippedEvent] })] })",
    );
    expect(files.get(ORDERS)?.text).toContain(
      'import { WorkflowsModule } from "#src/workflows/workflows.module";',
    );
  });

  it("says what stops it, and writes nothing", () => {
    const create = (event: NewEvent, text = ordersModule) =>
      createEvent(event, { path: ORDERS, text });

    expect(checkNewEvent({ ...shipped(), folder: "packages/orders/src" })).toBe(
      "An event is created in the src folder of an application (apps/<application>/src).",
    );
    expect(checkNewEvent({ ...shipped(), name: " " })).toBe("The name is empty.");
    expect(checkNewEvent({ ...shipped(), name: "Order.Shipped" })).toBe(
      "The name is written in lowercase words, digits and _, separated by dots: order.shipped.",
    );
    expect(checkNewEvent(shipped([{ name: "", type: "string" }]))).toBe("Field 1 has no name.");
    expect(checkNewEvent(shipped([{ name: "order-id", type: "uuid" }]))).toBe(
      "The name of the field order-id is written in letters, digits and _, without a digit at the start.",
    );
    expect(
      checkNewEvent(
        shipped([
          { name: "order_id", type: "uuid" },
          { name: "order_id", type: "string" },
        ]),
      ),
    ).toBe("Two fields are called order_id.");
    expect(create({ ...shipped(), name: "order.paid" })).toEqual({
      refused: "This module already declares orderPaidEvent.",
    });
    expect(
      create(
        shipped(),
        ordersModule.replace("{ events: [orderPaidEvent] }", "{ events: ORDER_EVENTS }"),
      ),
    ).toEqual({
      refused:
        "The events that this module declares are not a written list: declare the event in the Code view.",
    });
    expect(
      create(
        shipped(),
        ordersModule.replace(
          'import { orderPaidEvent } from "#src/orders/events/order-paid.event";',
          'import { orderShippedEvent } from "#src/legacy/order-shipped";',
        ),
      ),
    ).toEqual({
      refused: "This module already imports orderShippedEvent from another file.",
    });
  });
});

describe("a new function", () => {
  const reminders = { folder: "apps/api/src/orders", slug: "send-reminders" };

  it("goes in the functions folder of the one chosen with a first step, its class in the providers of its module", () => {
    const files = written(createFunction(reminders, { path: ORDERS, text: ordersModule }));

    const path = "apps/api/src/orders/functions/send-reminders.function.ts";
    expect(functionPathOf(reminders)).toBe(path);
    expect([...files.keys()]).toEqual([path, ORDERS]);

    const read = readFile(path, files.get(path)!.text);
    expect(read.problems).toEqual([]);
    const [declared] = read.elements as IndexedFunction[];
    expect(declared).toMatchObject({
      kind: "function",
      slug: "send-reminders",
      declaredAs: "SendReminders",
    });
    expect(declared?.steps.map((step) => step.method)).toEqual(["run"]);

    expect(files.get(ORDERS)?.text).toBe(`import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { SendReminders } from "#src/orders/functions/send-reminders.function";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],
  providers: [
    CheckoutWorkflow,
    SendReminders,
  ],
})
export class OrdersModule {}
`);
  });

  it("stays in a folder named functions", () => {
    expect(functionPathOf({ ...reminders, folder: "apps/api/src/orders/functions" })).toBe(
      "apps/api/src/orders/functions/send-reminders.function.ts",
    );
  });

  it("says what stops it, and writes nothing", () => {
    expect(checkNewFunction({ ...reminders, folder: "packages/orders/src" })).toBe(
      "A function is created in the src folder of an application (apps/<application>/src).",
    );
    expect(checkNewFunction({ ...reminders, slug: "Send reminders" })).toBe(
      "The name is written in lowercase letters, digits and hyphens, without a hyphen at either end: calculate-shipping.",
    );
    expect(
      createFunction(
        { ...reminders, slug: "checkout-workflow" },
        { path: ORDERS, text: ordersModule },
      ),
    ).toEqual({ refused: "This module already imports CheckoutWorkflow from another file." });
    expect(
      createFunction(reminders, {
        path: ORDERS,
        text: ordersModule.replace(
          "providers: [\n    CheckoutWorkflow,\n  ]",
          "providers: PROVIDERS",
        ),
      }),
    ).toEqual({
      refused: "The providers of this module are not a list of classes: add it in the Code view.",
    });
  });
});

describe("a new table", () => {
  // The schema as the generator writes it, with one table and with none.
  const schema = `// The tables of the project, one file each in tables/, exported here for drizzle-kit.
export * from "./tables/orders.table";
// Those of the workflow engine, which share these migrations.
export * from "@repo/workflow/tables";
`;
  const emptySchema = `// The tables of the project, one file each in tables/, exported here for drizzle-kit.
// Those of the workflow engine, which share these migrations.
export * from "@repo/workflow/tables";
`;
  const shipments = (columns: NewTable["columns"] = []): NewTable => ({
    name: "shipments",
    columns,
  });

  it("goes in the tables of the project with its key, its columns and its date, exported after the other tables", () => {
    const table = shipments([
      { name: "order_id", type: "uuid" },
      { name: "parcels", type: "int" },
      { name: "weight", type: "number" },
      { name: "carrier", type: "string" },
      { name: "insured", type: "boolean" },
      { name: "shipped_at", type: "datetime" },
    ]);
    const files = written(createTable(table, { path: SCHEMA_PATH, text: schema }));

    const path = "packages/db/src/tables/shipments.table.ts";
    expect(tablePathOf(table.name)).toBe(path);
    expect([...files.keys()]).toEqual([path, SCHEMA_PATH]);
    expect(files.get(path)?.added).toBe(true);
    expect(files.get(SCHEMA_PATH)?.added).toBe(false);

    expect(files.get(path)?.text).toBe(`import { sql } from "drizzle-orm";
import { boolean, doublePrecision, integer, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const shipmentsTable = snakeCase.table("shipments", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  order_id: uuid().notNull(),
  parcels: integer().notNull(),
  weight: doublePrecision().notNull(),
  carrier: text().notNull(),
  insured: boolean().notNull(),
  shipped_at: timestamp({ withTimezone: true }).notNull(),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`);
    const read = readFile(path, files.get(path)!.text);
    expect(read.problems).toEqual([]);
    const [declared] = read.elements as IndexedTable[];
    expect(declared).toMatchObject({
      kind: "table",
      name: "shipments",
      declaredAs: "shipmentsTable",
    });
    expect(declared?.columns.map(({ name, type }) => [name, type])).toEqual([
      ["id", "uuid"],
      ["order_id", "uuid"],
      ["parcels", "integer"],
      ["weight", "doublePrecision"],
      ["carrier", "text"],
      ["insured", "boolean"],
      ["shipped_at", "timestamp"],
      ["created_at", "timestamp"],
    ]);

    expect(files.get(SCHEMA_PATH)?.text)
      .toBe(`// The tables of the project, one file each in tables/, exported here for drizzle-kit.
export * from "./tables/orders.table";
export * from "./tables/shipments.table";
// Those of the workflow engine, which share these migrations.
export * from "@repo/workflow/tables";
`);
  });

  // Only a boolean and a list of choices took one: `quantite` at 1 had to be written in the code
  // (gardening test of 2026-12-15, K9).
  it("writes the default typed for a text, a number, an amount, a day and a moment (K9)", () => {
    const created = written(
      createTable(
        {
          name: "reservations",
          columns: [
            { name: "note", type: "string", default: 'Dit "urgent"' },
            { name: "quantite", type: "int", default: "1" },
            { name: "montant", type: "decimal", default: "1 250,50" },
            { name: "remise", type: "number", default: "-0,25" },
            { name: "jour", type: "date", default: "now" },
            { name: "debut", type: "datetime", default: "now" },
          ],
        },
        { path: SCHEMA_PATH, text: schema },
      ),
    ).get("packages/db/src/tables/reservations.table.ts")!.text;
    expect(created).toContain(`  note: text().notNull().default("Dit \\"urgent\\""),
  quantite: integer().notNull().default(1),
  montant: numeric({ precision: 12, scale: 2 }).notNull().default("1250.50"),
  remise: doublePrecision().notNull().default(-0.25),
  jour: date().notNull().defaultNow(),
  debut: timestamp({ withTimezone: true }).notNull().defaultNow(),
`);
  });

  it("refuses a default its column would not hold (K9)", () => {
    const refusals: [NewColumn, string][] = [
      [
        { name: "quantite", type: "int", default: "1,5" },
        "The default value of quantite, 1,5, is not a whole number.",
      ],
      [
        { name: "quantite", type: "int", default: "3000000000" },
        "The default value of quantite, 3000000000, is larger than an integer can hold.",
      ],
      [
        { name: "remise", type: "number", default: "dix" },
        "The default value of remise, dix, is not a number.",
      ],
      [
        { name: "montant", type: "decimal", default: "0,125" },
        "The default value of montant, 0,125, has more than two digits after the decimal point.",
      ],
      [
        { name: "montant", type: "decimal", default: "12345678901" },
        "The default value of montant, 12345678901, has more than ten digits before the decimal point.",
      ],
      [
        { name: "jour", type: "date", default: "2026-12-15" },
        "The column jour only takes the time of writing as its default: write another value in the code.",
      ],
    ];
    for (const [column, refused] of refusals) {
      expect(checkNewTable({ name: "reservations", columns: [column] })).toBe(refused);
    }
  });

  // Gardening test of 2026-12-14: every column came out required with no default (J2), a number
  // as a doublePrecision even for an amount (J4), and a relation, a list of choices or a day had
  // to be written in code (J1).
  it("writes a column optional or with a default, a decimal, a day, a list as a pgEnum of its file, a relation with its import", () => {
    const clients = tableReferenceOf(
      readFile(
        "packages/db/src/tables/clients.table.ts",
        `export const clientsTable = snakeCase.table("clients", { id: uuid().primaryKey().default(sql\`uuidv7()\`), nom: text().notNull() });\n`,
      ).elements[0] as IndexedTable,
    );
    expect(clients).toEqual({
      name: "clients",
      declaredAs: "clientsTable",
      path: "packages/db/src/tables/clients.table.ts",
      key: "uuid",
    });
    const table: NewTable = {
      name: "chantiers",
      columns: [
        { name: "client_id", type: "relation", references: clients },
        {
          name: "statut",
          type: "enum",
          values: ["prévu", "en cours", "terminé", "facturé"],
          default: "prévu",
        },
        { name: "debut", type: "date" },
        { name: "montant", type: "decimal" },
        { name: "surface", type: "number", optional: true },
        { name: "urgent", type: "boolean", default: false },
        { name: "note", type: "string", optional: true },
        { name: "equipe_id", type: "relation", optional: true, references: clients },
      ],
    };
    const path = "packages/db/src/tables/chantiers.table.ts";
    const files = written(createTable(table, { path: SCHEMA_PATH, text: schema }));

    expect(files.get(path)?.text).toBe(`import { sql } from "drizzle-orm";
import { boolean, date, doublePrecision, numeric, pgEnum, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { clientsTable } from "./clients.table";

export const chantiersStatutEnum = pgEnum("chantiers_statut", ["prévu", "en cours", "terminé", "facturé"]);

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  client_id: uuid().notNull().references(() => clientsTable.id),
  statut: chantiersStatutEnum().notNull().default("prévu"),
  debut: date().notNull(),
  montant: numeric({ precision: 12, scale: 2 }).notNull(),
  surface: doublePrecision(),
  urgent: boolean().notNull().default(false),
  note: text(),
  equipe_id: uuid().references(() => clientsTable.id),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`);
    // The index reads it back as written: what a row must give, what it may leave.
    const read = readFile(path, files.get(path)!.text);
    expect(read.problems).toEqual([]);
    const [declared] = read.elements as IndexedTable[];
    expect(
      declared?.columns.map(({ name, type, values, required, filled }) => ({
        name,
        type,
        ...(values ? { values } : {}),
        ...(required ? { required } : {}),
        ...(filled ? { filled } : {}),
      })),
    ).toEqual([
      { name: "id", type: "uuid", filled: true },
      { name: "client_id", type: "uuid", required: true },
      {
        name: "statut",
        type: "chantiersStatutEnum",
        values: ["prévu", "en cours", "terminé", "facturé"],
        filled: true,
      },
      { name: "debut", type: "date", required: true },
      { name: "montant", type: "numeric", required: true },
      { name: "surface", type: "doublePrecision" },
      { name: "urgent", type: "boolean", filled: true },
      { name: "note", type: "text" },
      { name: "equipe_id", type: "uuid" },
      { name: "created_at", type: "timestamp", filled: true },
    ]);
  });

  it("points a relation at the key id of a table, of its type, from wherever its file is", () => {
    const tableOf = (path: string, id: string) =>
      readFile(path, `export const teamsTable = snakeCase.table("teams", { ${id} });\n`)
        .elements[0] as IndexedTable;
    const teams = (id: string) => tableOf("packages/db/src/tables/teams.table.ts", id);
    expect(tableReferenceOf(teams("id: serial().primaryKey()"))?.key).toBe("integer");
    expect(
      tableReferenceOf(teams("id: integer().primaryKey().generatedAlwaysAsIdentity()"))?.key,
    ).toBe("integer");
    expect(tableReferenceOf(teams("id: text().primaryKey()"))?.key).toBe("text");
    // No key id, or one whose values a column of this kind could not hold as they are.
    expect(tableReferenceOf(teams("code: text().primaryKey()"))).toBeUndefined();
    expect(tableReferenceOf(teams("id: bigserial({ mode: 'bigint' }).primaryKey()"))).toBe(
      undefined,
    );

    const elsewhere = tableReferenceOf(
      tableOf("packages/db/src/legacy/teams.table.ts", "id: serial().primaryKey()"),
    )!;
    const files = written(
      createTable(
        {
          name: "members",
          columns: [{ name: "team_id", type: "relation", references: elsewhere }],
        },
        { path: SCHEMA_PATH, text: schema },
      ),
    );
    const text = files.get("packages/db/src/tables/members.table.ts")!.text;
    expect(text).toContain('import { teamsTable } from "../legacy/teams.table";');
    expect(text).toContain("team_id: integer().notNull().references(() => teamsTable.id),");
    expect(text).toContain(
      'import { integer, snakeCase, timestamp, uuid } from "drizzle-orm/pg-core";',
    );
  });

  it("starts with its key and its date alone, and is the first a schema with no table exports", () => {
    const files = written(
      createTable({ name: "order_items", columns: [] }, { path: SCHEMA_PATH, text: emptySchema }),
    );
    const path = "packages/db/src/tables/order_items.table.ts";
    expect(files.get(path)?.text).toBe(`import { sql } from "drizzle-orm";
import { snakeCase, timestamp, uuid } from "drizzle-orm/pg-core";

export const orderItemsTable = snakeCase.table("order_items", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`);
    expect(files.get(SCHEMA_PATH)?.text)
      .toBe(`// The tables of the project, one file each in tables/, exported here for drizzle-kit.
export * from "./tables/order_items.table";
// Those of the workflow engine, which share these migrations.
export * from "@repo/workflow/tables";
`);
    // A schema with no export at all takes it at its end.
    expect(
      written(createTable(shipments(), { path: SCHEMA_PATH, text: "// Nothing yet." })).get(
        SCHEMA_PATH,
      )?.text,
    ).toBe(`// Nothing yet.
export * from "./tables/shipments.table";
`);
  });

  it("says what stops it, and writes nothing", () => {
    const refusals: [NewTable, string][] = [
      [{ name: " ", columns: [] }, "The name is empty."],
      [
        { name: "Shipments", columns: [] },
        "The name is written in lowercase letters, digits and _, without a digit at the start: shipments.",
      ],
      [
        { name: "2shipments", columns: [] },
        "The name is written in lowercase letters, digits and _, without a digit at the start: shipments.",
      ],
      [shipments([{ name: "", type: "string" }]), "Column 1 has no name."],
      [
        shipments([{ name: "orderId", type: "uuid" }]),
        "The name of the column orderId is written in lowercase letters, digits and _, without a digit at the start.",
      ],
      [shipments([{ name: "id", type: "uuid" }]), "The table already has its column id."],
      [
        shipments([{ name: "created_at", type: "datetime" }]),
        "The table already has its column created_at.",
      ],
      [
        shipments([
          { name: "carrier", type: "string" },
          { name: "carrier", type: "int" },
        ]),
        "Two columns are called carrier.",
      ],
      [
        shipments([{ name: "status", type: "enum", values: [] }]),
        "The list of choices status has no value.",
      ],
      [
        shipments([{ name: "status", type: "enum", values: ["sent", " "] }]),
        "The list of choices status has an empty value.",
      ],
      [
        shipments([{ name: "status", type: "enum", values: ["sent", "sent"] }]),
        "The list of choices status has the value sent twice.",
      ],
      [
        shipments([{ name: "status", type: "enum", values: ["é".repeat(32)] }]),
        `The value ${"é".repeat(32)} of status is longer than the 63 bytes that Postgres accepts.`,
      ],
      [
        shipments([{ name: "status", type: "enum", values: ["sent"], default: "lost" }]),
        "The default value of status, lost, is not one of its values.",
      ],
      [
        shipments([{ name: "insured", type: "boolean", default: "yes" }]),
        "The default value of insured is Yes or No.",
      ],
      [
        shipments([{ name: "carrier", type: "uuid", default: "post" }]),
        "The column carrier takes no default value here: write it in the code.",
      ],
      [
        shipments([{ name: "order_id", type: "relation" }]),
        "The relation order_id does not say to which table.",
      ],
    ];
    for (const [table, refused] of refusals) {
      expect(checkNewTable(table)).toBe(refused);
      expect(createTable(table, { path: SCHEMA_PATH, text: schema })).toEqual({ refused });
    }
    expect(
      createTable({ name: "orders", columns: [] }, { path: SCHEMA_PATH, text: schema }),
    ).toEqual({ refused: "schema.ts already exports ./tables/orders.table." });
  });
});
