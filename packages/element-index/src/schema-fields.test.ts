import { describe, expect, it } from "vitest";

import { readFile } from "./index";
import { demoFiles } from "./test-corpus";
import type { CodeRule, IndexedEvent, IndexedWorkflow, SchemaShape } from "./types";

// The fields of a zod schema as the field tables show them (G3 of the big test): their type,
// whether they are a list (« Tableau ») or may be left out, and their constraints, read from the
// code without running it. What the reader does not read stays code, said as such.

const EVENT = "apps/api/src/orders/events/order-placed.event.ts";
const WORKFLOW = "apps/api/src/orders/workflows/checkout.workflow.ts";

/** The schema of an event whose `z.object` holds the properties given. */
const eventWith = (shape: string, after = "", head = "") => {
  const text = `import { defineEvent } from "@repo/workflow";
import { z } from "zod";
${head}
export const orderPlacedEvent = defineEvent("order.placed", z.object({
${shape}
})${after});
`;
  return readFile(EVENT, text).elements[0] as IndexedEvent;
};

/** Rules without their place, which a test of its own looks at. */
const placeless = (rules: readonly CodeRule[] | undefined) =>
  rules?.map(({ at: _at, ...rule }) => rule);

/** The fields read, without their code and their place: what each test looks at. */
const shown = (schema: SchemaShape | undefined) =>
  schema?.fields.map(({ code: _code, at: _at, rules, ...field }) =>
    rules ? { ...field, rules: placeless(rules) } : field,
  );

describe("the fields of a schema", () => {
  it("reads the type and the constraints of each field of an event, in the order of its code", () => {
    const event = eventWith(`  order_id: z.uuid(),
  total_cents: z.int().positive(),
  note: z.string().min(3).max(80).optional(),`);
    expect(shown(event.schema)).toEqual([
      { name: "order_id", type: "text", format: "uuid" },
      { name: "total_cents", type: "number", int: true, min: { value: 0, exclusive: true } },
      { name: "note", type: "text", min: { value: 3 }, max: { value: 80 }, optional: true },
    ]);
    // The names stay as they were, for those who read only them.
    expect(event.fields).toEqual(["order_id", "total_cents", "note"]);
  });

  it("reads the bounds of a number, inclusive or not, whole or not, and a step", () => {
    const event = eventWith(`  quantity: z.number().int().min(1).max(100).multipleOf(5),
  ratio: z.number().gte(-1).lt(1),
  stock: z.coerce.number().nonnegative(),`);
    expect(shown(event.schema)).toEqual([
      {
        name: "quantity",
        type: "number",
        int: true,
        min: { value: 1 },
        max: { value: 100 },
        multipleOf: 5,
      },
      {
        name: "ratio",
        type: "number",
        min: { value: -1 },
        max: { value: 1, exclusive: true },
      },
      { name: "stock", type: "number", min: { value: 0 } },
    ]);
  });

  it("reads the format, the length and the pattern of a text", () => {
    const event = eventWith(`  email: z.email(),
  site: z.url(),
  placed_at: z.iso.datetime(),
  day: z.iso.date(),
  code: z.string().regex(/^[A-Z]{3}$/),
  pin: z.string().length(4),
  old_style: z.string().email(),`);
    expect(shown(event.schema)).toEqual([
      { name: "email", type: "text", format: "email" },
      { name: "site", type: "text", format: "url" },
      { name: "placed_at", type: "text", format: "datetime" },
      { name: "day", type: "text", format: "date" },
      { name: "code", type: "text", pattern: "/^[A-Z]{3}$/" },
      { name: "pin", type: "text", min: { value: 4 }, max: { value: 4 } },
      { name: "old_style", type: "text", format: "email" },
    ]);
  });

  it("reads a list of fields, of objects, and how many elements it holds", () => {
    const event = eventWith(`  tags: z.string().array().nonempty(),
  items: z
    .array(z.object({ product_id: z.uuid(), quantity: z.int().min(1).max(20) }))
    .min(1)
    .max(50),`);
    expect(shown(event.schema)).toEqual([
      { name: "tags", type: "text", array: true, items: { min: 1 } },
      { name: "items", type: "object", array: true, items: { min: 1, max: 50 } },
      // The fields of its objects follow it, flat, each saying where it is.
      { name: "product_id", parent: "items[]", type: "text", format: "uuid" },
      {
        name: "quantity",
        parent: "items[]",
        type: "number",
        int: true,
        min: { value: 1 },
        max: { value: 20 },
      },
    ]);
  });

  it("says where the field of an object in an object is", () => {
    const event = eventWith(`  address: z.object({
    city: z.string(),
    geo: z.object({ lat: z.number() }).optional(),
  }),`);
    expect(shown(event.schema)).toEqual([
      { name: "address", type: "object" },
      { name: "city", parent: "address", type: "text" },
      { name: "geo", parent: "address", type: "object", optional: true },
      { name: "lat", parent: "address.geo", type: "number" },
    ]);
  });

  it("reads a list of values written as strings, and says one written otherwise is a list", () => {
    const event = eventWith(
      `  priority: z.enum(["low", "high", "urgent"]),
  status: z.enum(Status),`,
      "",
      'import { Status } from "#src/orders/status";',
    );
    expect(shown(event.schema)).toEqual([
      { name: "priority", type: "enum", values: ["low", "high", "urgent"] },
      { name: "status", type: "enum" },
    ]);
  });

  it("takes a field with a default for one the caller may leave out", () => {
    const event = eventWith(`  quantity: z.int().min(1).default(1),
  active: z.boolean(),`);
    expect(shown(event.schema)).toEqual([
      {
        name: "quantity",
        type: "number",
        int: true,
        min: { value: 1 },
        optional: true,
        defaultCode: "1",
      },
      { name: "active", type: "boolean" },
    ]);
  });

  it("names a rule in code by its function, else by its method, on a field or on all of them", () => {
    const event = eventWith(
      `  day: z.iso.date().refine(isWorkday, "Un jour ouvré"),
  name: z.string().trim().min(1),
  start: z.int(),
  end: z.int(),`,
      ".refine((value) => value.end > value.start)",
    );
    expect(shown(event.schema)).toEqual([
      {
        name: "day",
        type: "text",
        format: "date",
        rules: [
          {
            name: "isWorkday",
            code: '.refine(isWorkday, "Un jour ouvré")',
            check: "isWorkday",
            message: "Un jour ouvré",
          },
        ],
      },
      {
        name: "name",
        type: "text",
        min: { value: 1 },
        rules: [{ name: "trim", code: ".trim()" }],
      },
      { name: "start", type: "number", int: true },
      { name: "end", type: "number", int: true },
    ]);
    expect(placeless(event.schema?.rules)).toEqual([
      {
        name: "refine",
        code: ".refine((value) => value.end > value.start)",
        check: "(value) => value.end > value.start",
      },
    ]);
  });

  it("reads the check and the message of a rule that only checks, and where it is (G3)", () => {
    const text = `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPlacedEvent = defineEvent("order.placed", z.object({
  day: z.iso.date().refine(isWorkday, { message: "Un jour ouvré", path: ["day"] }),
  start: z
    .date()
    .superRefine((value, context) => check(value, context))
    .refine(isAfter, "Trop tard", "trois"),
  name: z.string().trim(),
}));
`;
    const [day, start, name] =
      (readFile(EVENT, text).elements[0] as IndexedEvent).schema?.fields ?? [];
    expect(placeless(day?.rules)).toEqual([
      {
        name: "isWorkday",
        code: '.refine(isWorkday, { message: "Un jour ouvré", path: ["day"] })',
        check: "isWorkday",
        messageCode: '{ message: "Un jour ouvré", path: ["day"] }',
      },
    ]);
    // A .superRefine says its messages in its check; three arguments are no refine it knows.
    expect(placeless(start?.rules)).toEqual([
      {
        name: "superRefine",
        code: ".superRefine((value, context) => check(value, context))",
        check: "(value, context) => check(value, context)",
      },
      { name: "isAfter", code: '.refine(isAfter, "Trop tard", "trois")' },
    ]);
    // A rule that changes the value is code.
    expect(placeless(name?.rules)).toEqual([{ name: "trim", code: ".trim()" }]);
    // Each from its dot, on its line.
    const [rule] = start?.rules ?? [];
    expect(rule && text.slice(rule.at.from, rule.at.to)).toBe(rule?.code);
    expect(rule?.at).toMatchObject({ line: 8, endLine: 8 });
  });

  it("keeps the zod of a field it does not read, and the code and the place of each", () => {
    const event = eventWith(`  amount: z.union([z.int(), z.string()]),
  kind: z.literal("gift"),`);
    expect(shown(event.schema)).toEqual([
      { name: "amount", type: "code" },
      { name: "kind", type: "code" },
    ]);
    const [amount] = event.schema?.fields ?? [];
    expect(amount?.code).toBe("z.union([z.int(), z.string()])");
    expect(amount?.at.line).toBe(5);
  });

  it("reads the documentation of a field: its text, or the code that gives it", () => {
    const event = eventWith(`  order_id: z.uuid().describe("La commande payée"),
  note: z.string().optional().describe(\`Ce que le client a écrit,
sur deux lignes\`),
  tags: z.array(z.string().describe("Un mot")),
  lines: z.array(z.object({ sku: z.string().describe("Référence") })).describe("Les lignes"),
  amount: z.int().describe(AMOUNT_DOC),
  total: z.int().describe(AMOUNT_DOC).describe("Le total"),`);
    expect(
      event.schema?.fields.map(({ name, description, descriptionCode }) => ({
        name,
        description,
        descriptionCode,
      })),
    ).toEqual([
      { name: "order_id", description: "La commande payée" },
      { name: "note", description: "Ce que le client a écrit,\nsur deux lignes" },
      // Said of what a list holds, it is the list's too.
      { name: "tags", description: "Un mot" },
      { name: "lines", description: "Les lignes" },
      { name: "sku", description: "Référence" },
      { name: "amount", descriptionCode: "AMOUNT_DOC" },
      // The last one is what zod keeps.
      { name: "total", description: "Le total" },
    ]);
    // Documentation, not a constraint: no rule in code.
    expect(event.schema?.fields.every((field) => field.rules === undefined)).toBe(true);
  });

  it("reads « Sans doublon » on a list of texts, numbers or values, written in one form", () => {
    const event =
      eventWith(`  tags: z.array(z.string()).min(1).refine((items) => new Set(items).size === items.length, "Expected no duplicates"),
  codes: z.int().array().refine((codes) =>new Set( codes ).size===codes.length),
  sizes: z.array(z.enum(["S", "M"])).refine(sizes => new Set(sizes).size === sizes.length),
  days: z.array(z.date()).refine((items) => new Set(items).size === items.length),
  pairs: z.array(z.string()).refine((items) => new Set(items).size === other.length),`);
    const fields = event.schema?.fields ?? [];
    expect(fields.find((field) => field.name === "tags")).toMatchObject({
      type: "text",
      array: true,
      items: { min: 1, unique: true },
    });
    expect(fields.find((field) => field.name === "tags")?.rules).toBeUndefined();
    expect(fields.find((field) => field.name === "codes")).toMatchObject({
      type: "number",
      int: true,
      items: { unique: true },
    });
    expect(fields.find((field) => field.name === "sizes")).toMatchObject({
      type: "enum",
      items: { unique: true },
    });
    // Two dates are two objects to `new Set`, and a check of another list is another check.
    for (const name of ["days", "pairs"]) {
      const field = fields.find((each) => each.name === name);
      expect(field?.items?.unique).toBeUndefined();
      expect(placeless(field?.rules)).toEqual([
        {
          name: "refine",
          code: `.refine(${field?.rules?.[0]?.check})`,
          check: expect.stringContaining("new Set"),
        },
      ]);
    }
  });

  it("reads the dates a date comes after and before, each included, when written as such", () => {
    const event =
      eventWith(`  shipped_at: z.date().min(new Date("2026-01-01")).max(new Date("2026-12-31T23:59:59Z")),
  paid_at: z.date().min(new Date("2026-02-31")).max(new Date(LAST_DAY)),
  due_at: z.date().min(new Date(2026, 0, 1), "Trop tôt"),`);
    expect(shown(event.schema)).toEqual([
      { name: "shipped_at", type: "date", after: "2026-01-01", before: "2026-12-31T23:59:59Z" },
      {
        name: "paid_at",
        type: "date",
        // No such day, and a day the code gives: rules in code.
        rules: [
          { name: "min", code: '.min(new Date("2026-02-31"))' },
          { name: "max", code: ".max(new Date(LAST_DAY))" },
        ],
      },
      {
        name: "due_at",
        type: "date",
        rules: [{ name: "min", code: '.min(new Date(2026, 0, 1), "Trop tôt")' }],
      },
    ]);
  });

  it("reads no schema it could not read whole: a spread, a reshaped object, a name not of zod", () => {
    expect(eventWith("  ...base.shape,\n  note: z.string(),").schema).toBeUndefined();
    expect(eventWith("  note: z.string(),", ".extend({ more: z.int() })").schema).toBeUndefined();
    const text = `import { defineEvent } from "@repo/workflow";
import { v as z } from "#src/validation";

export const orderPlacedEvent = defineEvent("order.placed", z.object({ note: z.string() }));
`;
    const event = readFile(EVENT, text).elements[0] as IndexedEvent;
    expect(event.schema).toBeUndefined();
    expect(event.fields).toEqual(["note"]);
  });
});

describe("the input of a workflow", () => {
  /** A workflow of the settings given, after the lines given. */
  const workflowWith = (settings: string, before = "") =>
    readFile(
      WORKFLOW,
      `import { defineWorkflow } from "@repo/workflow";
import { z } from "zod";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
${before}
export const checkout = defineWorkflow({
  slug: "checkout",
  version: 1,
${settings}
  async run() {},
});
`,
    ).elements[0] as IndexedWorkflow;

  it("reads a schema of its own, in its settings or in a constant of its file", () => {
    const inline = workflowWith(`  trigger: { type: "manual" },
  input: z.object({ order_id: z.uuid() }),`);
    expect(shown(inline.input)).toEqual([{ name: "order_id", type: "text", format: "uuid" }]);
    const constant = workflowWith(
      `  trigger: { type: "manual" },
  input: checkoutInput,`,
      "const checkoutInput = z.object({ card_token: z.string().min(1) });",
    );
    expect(shown(constant.input)).toEqual([
      { name: "card_token", type: "text", min: { value: 1 } },
    ]);
  });

  it("leaves the input that is the schema of an event to that event", () => {
    const workflow = workflowWith(`  trigger: { type: "event", event: "order.paid" },
  input: orderPaidEvent.schema,`);
    expect(workflow.inputOf).toBe("event");
    expect(workflow.input).toBeUndefined();
  });

  it("reads the input of the demo's checkout: an email, a token, a list of lines", () => {
    const file = demoFiles().find(({ path }) => path === WORKFLOW);
    const workflow = readFile(WORKFLOW, file?.text ?? "").elements[0] as IndexedWorkflow;
    expect(shown(workflow.input)).toEqual([
      { name: "customer_email", type: "text", format: "email" },
      { name: "card_token", type: "text", min: { value: 1 } },
      { name: "items", type: "object", array: true, items: { min: 1, max: 50 } },
      { name: "product_id", parent: "items[]", type: "text", format: "uuid" },
      {
        name: "quantity",
        parent: "items[]",
        type: "number",
        int: true,
        min: { value: 1 },
        max: { value: 20 },
      },
    ]);
  });
});
