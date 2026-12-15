import { describe, expect, it } from "vitest";

import { applyChanges, editWorkflow, type FieldEdit, fieldKindOf, readFile } from "./index";
import type { IndexedEvent, IndexedWorkflow, SchemaField } from "./types";

// The fields of a zod schema as a field table changes them (G3, the form of an event): one added,
// renamed, given another type, made a list or one that may be left out, or taken off. Each test
// reads the schema as the editor does, makes the edit, and reads the code written again: it says
// what was asked, and the rest of the field stays as written.

const EVENT = "apps/api/src/orders/events/order-placed.event.ts";

const eventOf = (schema: string) => `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPlacedEvent = defineEvent("order.placed", ${schema});
`;

/** A schema on its lines, one field a line. */
const lines = (...fields: string[]) => `z.object({\n${fields.map((f) => `  ${f},`).join("\n")}\n})`;

const fieldsOf = (text: string) =>
  (readFile(EVENT, text).elements[0] as IndexedEvent).schema?.fields ?? [];

type OnField = Exclude<FieldEdit, { kind: "field-add" }>;
type Change = OnField extends infer E
  ? E extends unknown
    ? Omit<E, "at" | "code">
    : never
  : never;

/** The text an edit gives, or its refusal. */
function edited(text: string, edit: FieldEdit, path = EVENT) {
  const result = editWorkflow(path, text, edit);
  return "refused" in result ? result : { text: applyChanges(text, result.changes) };
}

/**
 * Edits the field `name` (in `parent`) of an event whose schema is `schema`: its schema written
 * again, and its fields read again, or the refusal.
 */
function edit(schema: string, name: string, change: Change, parent?: string) {
  const text = eventOf(schema);
  const field = fieldsOf(text).find((each) => each.name === name && each.parent === parent);
  if (!field) throw new Error(`No field ${name}`);
  const result = edited(text, { ...change, at: field.at.from, code: field.code } as FieldEdit);
  if ("refused" in result) return result;
  return { schema: schemaIn(result.text), fields: fieldsOf(result.text) };
}

/** Adds the field `name` to the schema of the event. */
function add(schema: string, name: string) {
  const result = edited(eventOf(schema), { kind: "field-add", to: { event: 0 }, name });
  if ("refused" in result) return result;
  return { schema: schemaIn(result.text), fields: fieldsOf(result.text) };
}

/** The schema of the event in its text. */
const schemaIn = (text: string) =>
  text.slice(text.indexOf('"order.placed", ') + 16, text.lastIndexOf(");"));

const named = (fields: readonly SchemaField[], name: string) =>
  fields.find((field) => field.name === name);

describe("adding a field", () => {
  it("adds a text to an empty schema, on its line, and on its lines", () => {
    expect(add("z.object({})", "sku")).toMatchObject({ schema: "z.object({ sku: z.string() })" });
    expect(add("z.object({ id: z.uuid() })", "sku")).toMatchObject({
      schema: "z.object({ id: z.uuid(), sku: z.string() })",
    });
    expect(add(lines("id: z.uuid()", "amount: z.int()"), "sku")).toMatchObject({
      schema: lines("id: z.uuid()", "amount: z.int()", "sku: z.string()"),
      fields: [{ name: "id" }, { name: "amount" }, { name: "sku", type: "text" }],
    });
  });

  it("writes a name no identifier is as a string", () => {
    expect(add("z.object({})", "code postal")).toMatchObject({
      schema: 'z.object({ "code postal": z.string() })',
      fields: [{ name: "code postal" }],
    });
  });

  it("adds to the input of a workflow, in its settings or in a constant of its file", () => {
    const path = "apps/api/src/ops/workflows/sync.workflow.ts";
    const workflow = (
      input: string,
      before = "",
    ) => `import { defineWorkflow } from "@repo/workflow";
import { z } from "zod";
${before}
export const syncWorkflow = defineWorkflow({
  slug: "sync",
  trigger: { type: "manual" },
  input: ${input},
  run: async (_ctx, input) => input,
});
`;
    const added = (text: string) => {
      const result = edited(text, { kind: "field-add", to: { workflow: 0 }, name: "dry" }, path);
      return "refused" in result
        ? result
        : (readFile(path, result.text).elements[0] as IndexedWorkflow).input?.fields;
    };
    expect(added(workflow("z.object({ run: z.string() })"))).toMatchObject([
      { name: "run" },
      { name: "dry", type: "text" },
    ]);
    expect(
      added(workflow("syncInput", "\nconst syncInput = z.object({ run: z.string() });\n")),
    ).toMatchObject([{ name: "run" }, { name: "dry" }]);
  });

  it("refuses a name the schema has, no name, and a schema it does not read field by field", () => {
    expect(add("z.object({ sku: z.string() })", "sku")).toEqual({
      refused: "This schema already has a field sku.",
    });
    expect(add("z.object({})", " ")).toEqual({ refused: "A field has a name." });
    expect(add("z.object({})", "sku ")).toEqual({
      refused: "The name of a field neither starts nor ends with a space.",
    });
    expect(add("z.object({})", "__proto__")).toEqual({
      refused: "“__proto__” cannot name a field.",
    });
    const unread = "This schema is not read field by field: its fields are added in the Code view.";
    expect(add("z.object({ ...base })", "sku")).toEqual({ refused: unread });
    expect(add("placedSchema", "sku")).toEqual({ refused: unread });
    expect(add("z.object({}).extend({ id: z.uuid() })", "sku")).toEqual({ refused: unread });
  });
});

describe("the fields of an object in the schema", () => {
  const into = (schema: string, object: string, name: string, parent?: string) =>
    edit(schema, object, { kind: "field-add-in", name }, parent);

  it("adds a text to an object, to a list of objects written either way, and to an object in a list", () => {
    expect(into("z.object({ address: z.object({}) })", "address", "city")).toMatchObject({
      schema: "z.object({ address: z.object({ city: z.string() }) })",
      fields: [{ name: "address" }, { name: "city", parent: "address", type: "text" }],
    });
    expect(
      into("z.object({ items: z.array(z.object({ sku: z.string() })).min(1) })", "items", "qty"),
    ).toMatchObject({
      schema: "z.object({ items: z.array(z.object({ sku: z.string(), qty: z.string() })).min(1) })",
      fields: [{ name: "items" }, { name: "sku" }, { name: "qty", parent: "items[]" }],
    });
    expect(
      into("z.object({ items: z.object({ sku: z.string() }).array().optional() })", "items", "qty"),
    ).toMatchObject({
      schema:
        "z.object({ items: z.object({ sku: z.string(), qty: z.string() }).array().optional() })",
    });
    expect(
      into(
        "z.object({ items: z.array(z.object({ options: z.object({}) })) })",
        "options",
        "size",
        "items[]",
      ),
    ).toMatchObject({
      schema: "z.object({ items: z.array(z.object({ options: z.object({ size: z.string() }) })) })",
      fields: [{ name: "items" }, { name: "options" }, { name: "size", parent: "items[].options" }],
    });
  });

  it("adds on its own line in an object on its lines", () => {
    const schema = "z.object({\n  address: z.object({\n    city: z.string(),\n  }),\n})";
    expect(into(schema, "address", "zip")).toMatchObject({
      schema:
        "z.object({\n  address: z.object({\n    city: z.string(),\n    zip: z.string(),\n  }),\n})",
    });
  });

  it("refuses a field that is no object read field by field, and a name its object has", () => {
    const NOT_READ = {
      refused:
        "This field is not an object read field by field: its fields are added in the Code view.",
    };
    expect(into("z.object({ n: z.string() })", "n", "a")).toEqual(NOT_READ);
    // Read as code: the table shows its zod.
    expect(into("z.object({ n: z.object({ ...base }) })", "n", "a")).toEqual({
      refused: "This field is written in code: it is changed in the Code view.",
    });
    expect(into("z.object({ n: z.record(z.string(), z.int()) })", "n", "a")).toEqual({
      refused: "This field is written in code: it is changed in the Code view.",
    });
    expect(into("z.object({ n: z.object({ a: z.int() }) })", "n", "a")).toEqual({
      refused: "This schema already has a field a.",
    });
  });

  it("gives a field the type « objet », and another type to an object while it has no field", () => {
    const retype = (code: string, type: "text" | "number" | "object") =>
      edit(`z.object({ n: ${code} })`, "n", { kind: "field-type", type });
    expect(retype("z.string().min(3).optional()", "object")).toMatchObject({
      schema: "z.object({ n: z.object({}).optional() })",
      fields: [{ name: "n", type: "object", optional: true }],
    });
    expect(retype("z.object({})", "text")).toMatchObject({
      schema: "z.object({ n: z.string() })",
    });
    expect(retype("z.object({}).array()", "number")).toMatchObject({
      schema: "z.object({ n: z.number().array() })",
    });
    expect(retype("z.object({ a: z.string() })", "object")).toMatchObject({
      schema: "z.object({ n: z.object({ a: z.string() }) })",
    });
  });
});

describe("the documentation of a field", () => {
  const documented = (schema: string, name: string, description: string, parent?: string) =>
    edit(schema, name, { kind: "field-describe", description }, parent);

  it("writes it at the end of its zod, after how it is given, and reads it again", () => {
    expect(documented("z.object({ n: z.int().min(1).optional() })", "n", "Combien")).toMatchObject({
      schema: 'z.object({ n: z.int().min(1).optional().describe("Combien") })',
      fields: [{ name: "n", description: "Combien", optional: true, min: { value: 1 } }],
    });
    // A list written either way, and the field of an object in a list.
    expect(documented("z.object({ n: z.array(z.string()) })", "n", "Des mots")).toMatchObject({
      schema: 'z.object({ n: z.array(z.string()).describe("Des mots") })',
    });
    expect(
      documented(
        "z.object({ items: z.array(z.object({ sku: z.string() })) })",
        "sku",
        "Réf.",
        "items[]",
      ),
    ).toMatchObject({
      schema: 'z.object({ items: z.array(z.object({ sku: z.string().describe("Réf.") })) })',
    });
    // As the formatter writes a text: its quotes escaped; on several lines, a template.
    expect(documented("z.object({ n: z.string() })", "n", 'Le "nom"')).toMatchObject({
      schema: 'z.object({ n: z.string().describe("Le \\"nom\\"") })',
    });
    expect(
      documented("z.object({ n: z.string() })", "n", "Une ligne\r\net une autre\n"),
    ).toMatchObject({
      schema: "z.object({ n: z.string().describe(`Une ligne\net une autre`) })",
      fields: [{ name: "n", description: "Une ligne\net une autre" }],
    });
  });

  it("writes it on a line of its own in a chain on its lines", () => {
    const schema = lines("n: z\n    .string()\n    .min(3)");
    expect(documented(schema, "n", "Nom")).toMatchObject({
      schema: lines('n: z\n    .string()\n    .min(3)\n    .describe("Nom")'),
    });
  });

  it("changes the text of the one it has, in its place, and takes it off when it is emptied", () => {
    const schema = 'z.object({ n: z.string().describe("Ancien").optional() })';
    expect(documented(schema, "n", "Nouveau")).toMatchObject({
      schema: 'z.object({ n: z.string().describe("Nouveau").optional() })',
      fields: [{ name: "n", description: "Nouveau" }],
    });
    expect(documented(schema, "n", "  ")).toMatchObject({
      schema: "z.object({ n: z.string().optional() })",
    });
    // That of what a list holds goes too: else the field would still say it.
    const listed = documented(
      'z.object({ n: z.array(z.string().describe("Un")).describe("Deux") })',
      "n",
      "",
    );
    expect(listed).toMatchObject({ schema: "z.object({ n: z.array(z.string()) })" });
    expect("fields" in listed && listed.fields[0]?.description).toBeUndefined();
    // The same text: nothing changes.
    expect(documented(schema, "n", "Ancien")).toMatchObject({ schema });
  });

  it("refuses documentation the code gives otherwise than as a text, and a field in code", () => {
    const IN_CODE = {
      refused: "Its documentation is written in code: it is changed in the Code view.",
    };
    expect(documented("z.object({ n: z.string().describe(DOC) })", "n", "Nom")).toEqual(IN_CODE);
    expect(
      documented('z.object({ n: z.string().meta({ description: "Nom" }) })', "n", "Autre"),
    ).toEqual(IN_CODE);
    expect(documented("z.object({ n: z.union([z.string(), z.int()]) })", "n", "Nom")).toEqual({
      refused: "This field is written in code: it is changed in the Code view.",
    });
  });
});

describe("renaming a field", () => {
  it("changes its key and nothing of its zod", () => {
    expect(
      edit("z.object({ amount: z.int().min(1), id: z.uuid() })", "amount", {
        kind: "field-name",
        name: "total",
      }),
    ).toMatchObject({ schema: "z.object({ total: z.int().min(1), id: z.uuid() })" });
  });

  it("writes it as a string when it must, and bare when it can", () => {
    expect(
      edit("z.object({ zip: z.string() })", "zip", { kind: "field-name", name: "code postal" }),
    ).toMatchObject({ schema: 'z.object({ "code postal": z.string() })' });
    expect(
      edit('z.object({ "code postal": z.string() })', "code postal", {
        kind: "field-name",
        name: "zip",
      }),
    ).toMatchObject({ schema: "z.object({ zip: z.string() })" });
  });

  it("renames a field of an object in a list, under its path", () => {
    const result = edit(
      "z.object({ items: z.array(z.object({ sku: z.string() })) })",
      "sku",
      { kind: "field-name", name: "ref" },
      "items[]",
    );
    expect(result).toMatchObject({
      schema: "z.object({ items: z.array(z.object({ ref: z.string() })) })",
    });
  });

  it("refuses a name another field has; its own changes nothing", () => {
    expect(
      edit("z.object({ a: z.string(), b: z.string() })", "a", { kind: "field-name", name: "b" }),
    ).toEqual({ refused: "This schema already has a field b." });
    expect(
      edit("z.object({ a: z.string() })", "a", { kind: "field-name", name: "a" }),
    ).toMatchObject({ schema: "z.object({ a: z.string() })" });
  });
});

describe("giving a field another type", () => {
  it("writes the new constructor, the constraints of the old type gone", () => {
    expect(
      edit("z.object({ sku: z.email().min(3).max(80) })", "sku", {
        kind: "field-type",
        type: "number",
      }),
    ).toMatchObject({
      schema: "z.object({ sku: z.number() })",
      fields: [{ name: "sku", type: "number" }],
    });
    for (const [type, code] of [
      ["text", "z.string()"],
      ["boolean", "z.boolean()"],
      // A day as JSON gives it: an input or a payload comes as JSON, which has no Date (J14).
      ["date", "z.iso.date()"],
    ] as const) {
      expect(
        edit("z.object({ n: z.int().positive() })", "n", { kind: "field-type", type }),
      ).toMatchObject({ schema: `z.object({ n: ${code} })` });
    }
  });

  it("gives a day as « date », written z.iso.date(), and makes it a text again (test of 2026-12-13, J14)", () => {
    // Already a day: nothing to write.
    expect(
      edit("z.object({ jour: z.iso.date() })", "jour", { kind: "field-type", type: "date" }),
    ).toMatchObject({ schema: "z.object({ jour: z.iso.date() })" });
    expect(
      edit("z.object({ jour: z.iso.date().optional() })", "jour", {
        kind: "field-type",
        type: "text",
      }),
    ).toMatchObject({
      schema: "z.object({ jour: z.string().optional() })",
      fields: [{ name: "jour", type: "text" }],
    });
    // A text becomes a day, read as a text in that format; the Date of zod, which no JSON gives,
    // a day too.
    for (const code of ["z.string()", "z.date()"]) {
      expect(
        edit(`z.object({ jour: ${code} })`, "jour", { kind: "field-type", type: "date" }),
      ).toMatchObject({
        schema: "z.object({ jour: z.iso.date() })",
        fields: [{ name: "jour", type: "text", format: "date" }],
      });
    }
  });

  it("keeps its list, whether it may be left out, and its documentation", () => {
    expect(
      edit('z.object({ n: z.string().min(3).optional().describe("Nom") })', "n", {
        kind: "field-type",
        type: "number",
      }),
    ).toMatchObject({ schema: 'z.object({ n: z.number().optional().describe("Nom") })' });
    expect(
      edit("z.object({ n: z.string().min(3).array().min(1) })", "n", {
        kind: "field-type",
        type: "number",
      }),
    ).toMatchObject({
      schema: "z.object({ n: z.number().array().min(1) })",
      fields: [{ type: "number", array: true, items: { min: 1 } }],
    });
    expect(
      edit("z.object({ n: z.array(z.string().min(3)).nonempty() })", "n", {
        kind: "field-type",
        type: "boolean",
      }),
    ).toMatchObject({ schema: "z.object({ n: z.array(z.boolean()).nonempty() })" });
    expect(
      edit('z.object({ n: z.string().describe("Nom").array() })', "n", {
        kind: "field-type",
        type: "date",
      }),
    ).toMatchObject({ schema: 'z.object({ n: z.iso.date().describe("Nom").array() })' });
  });

  it("keeps « Sans doublon » on a list of texts, numbers or values, and takes it off another", () => {
    const unique = "(items) => new Set(items).size === items.length";
    expect(
      edit(`z.object({ n: z.array(z.string()).min(1).refine(${unique}) })`, "n", {
        kind: "field-type",
        type: "number",
      }),
    ).toMatchObject({
      schema: `z.object({ n: z.array(z.number()).min(1).refine(${unique}) })`,
      fields: [{ type: "number", items: { min: 1, unique: true } }],
    });
    expect(
      edit(`z.object({ n: z.string().array().refine(${unique}, "Deux fois").max(3) })`, "n", {
        kind: "field-type",
        type: "date",
      }),
    ).toMatchObject({
      schema: "z.object({ n: z.iso.date().array().max(3) })",
      fields: [{ type: "text", format: "date", items: { max: 3 } }],
    });
  });

  it("makes a list of values of its values, and a text again", () => {
    expect(
      edit("z.object({ status: z.string() })", "status", {
        kind: "field-type",
        type: "enum",
        values: ["paid", "sent"],
      }),
    ).toMatchObject({
      schema: 'z.object({ status: z.enum(["paid", "sent"]) })',
      fields: [{ type: "enum", values: ["paid", "sent"] }],
    });
    expect(
      edit('z.object({ status: z.enum(["paid"]) })', "status", {
        kind: "field-type",
        type: "text",
      }),
    ).toMatchObject({ schema: "z.object({ status: z.string() })" });
  });

  it("changes nothing for the type it has, however it is written", () => {
    for (const [code, type] of [
      ["z.int().min(1)", "int"],
      ["z.number().int()", "int"],
      ["z.number().min(1)", "number"],
      ["z.uuid()", "uuid"],
      ["z.string().uuid()", "uuid"],
      ["z.iso.datetime()", "datetime"],
    ] as const) {
      expect(edit(`z.object({ n: ${code} })`, "n", { kind: "field-type", type })).toMatchObject({
        schema: `z.object({ n: ${code} })`,
      });
    }
  });

  // The types of a column, of an input and of a new event's payload were three lists: an uuid was
  // a column's, not an input's (test of 2026-12-13, J15).
  it("gives an integer, an uuid, a moment, each with its constructor, as a column has them (J15)", () => {
    for (const [type, code, read] of [
      ["int", "z.int()", { type: "number", int: true }],
      ["uuid", "z.uuid()", { type: "text", format: "uuid" }],
      ["datetime", "z.iso.datetime()", { type: "text", format: "datetime" }],
    ] as const) {
      expect(
        edit("z.object({ n: z.string().min(3) })", "n", { kind: "field-type", type }),
      ).toMatchObject({ schema: `z.object({ n: ${code} })`, fields: [{ name: "n", ...read }] });
    }
    // An integer is a number with its bounds, and a number an integer with them.
    expect(
      edit("z.object({ n: z.int().min(1).max(9) })", "n", { kind: "field-type", type: "number" }),
    ).toMatchObject({ schema: "z.object({ n: z.number().min(1).max(9) })" });
    expect(
      edit("z.object({ n: z.number().min(1) })", "n", { kind: "field-type", type: "int" }),
    ).toMatchObject({ schema: "z.object({ n: z.int().min(1) })" });
    // « Sans doublon » stays on a list of uuids.
    const unique = "(items) => new Set(items).size === items.length";
    expect(
      edit(`z.object({ n: z.array(z.string()).refine(${unique}) })`, "n", {
        kind: "field-type",
        type: "uuid",
      }),
    ).toMatchObject({ schema: `z.object({ n: z.array(z.uuid()).refine(${unique}) })` });

    // The type of a field as its row says it.
    expect(fieldKindOf({ type: "number", int: true })).toBe("int");
    expect(fieldKindOf({ type: "number" })).toBe("number");
    expect(fieldKindOf({ type: "text", format: "uuid" })).toBe("uuid");
    expect(fieldKindOf({ type: "text", format: "date" })).toBe("date");
    expect(fieldKindOf({ type: "text", format: "datetime" })).toBe("datetime");
    expect(fieldKindOf({ type: "text", format: "email" })).toBe("text");
    expect(fieldKindOf({ type: "date" })).toBe("date");
    expect(fieldKindOf({ type: "code" })).toBe(undefined);
  });

  it("refuses what the new type would leave wrong, or what it does not write", () => {
    const retype = (code: string, type: "text" | "number" | "enum" = "number", values?: string[]) =>
      edit(`z.object({ n: ${code} })`, "n", {
        kind: "field-type",
        type,
        ...(values ? { values } : {}),
      });
    expect(retype("z.string().trim()")).toEqual({
      refused: "This field has rules in code: its type is changed in the Code view.",
    });
    expect(retype("z.string().array().refine((all) => all.length > 0)")).toEqual({
      refused: "This field has rules in code: its type is changed in the Code view.",
    });
    expect(retype('z.string().default("a")')).toEqual({
      refused: "This field has a default value: it is changed in the Code view.",
    });
    expect(retype("z.coerce.string()")).toEqual({
      refused: "This field is written z.coerce: its type is changed in the Code view.",
    });
    expect(retype("z.object({ a: z.string() })")).toEqual({
      refused: "This field is an object: its type is changed in the Code view.",
    });
    expect(retype("z.optional(z.string())")).toEqual({
      refused: "This field is written z.optional(…): it is changed in the Code view.",
    });
    expect(retype("z.union([z.string(), z.int()])")).toEqual({
      refused: "This field is written in code: it is changed in the Code view.",
    });
    expect(retype("z.string()", "enum")).toEqual({
      refused: "A list of values has at least one.",
    });
    expect(retype("z.string()", "enum", ["a", "a"])).toEqual({
      refused: "Each value of the list is unique.",
    });
  });
});

describe("making a field a list", () => {
  it("adds .array() after its constraints, before how it is given", () => {
    expect(
      edit("z.object({ sku: z.string().min(3) })", "sku", { kind: "field-array", array: true }),
    ).toMatchObject({
      schema: "z.object({ sku: z.string().min(3).array() })",
      fields: [{ array: true, min: { value: 3 } }],
    });
    expect(
      edit('z.object({ sku: z.string().optional().describe("Réf.") })', "sku", {
        kind: "field-array",
        array: true,
      }),
    ).toMatchObject({
      schema: 'z.object({ sku: z.string().array().optional().describe("Réf.") })',
      fields: [{ array: true, optional: true }],
    });
  });

  it("keeps a chain on its lines on its lines", () => {
    expect(
      edit(lines("sku: z\n    .string()\n    .min(3)\n    .optional()"), "sku", {
        kind: "field-array",
        array: true,
      }),
    ).toMatchObject({
      schema: lines("sku: z\n    .string()\n    .min(3)\n    .array()\n    .optional()"),
    });
  });

  it("takes the list away with the bounds of its elements, written either way", () => {
    expect(
      edit("z.object({ sku: z.string().min(3).array().min(1).optional() })", "sku", {
        kind: "field-array",
        array: false,
      }),
    ).toMatchObject({
      schema: "z.object({ sku: z.string().min(3).optional() })",
      fields: [{ min: { value: 3 }, optional: true }],
    });
    expect(
      edit('z.object({ n: z.array(z.int().min(1)).nonempty().describe("Lots") })', "n", {
        kind: "field-array",
        array: false,
      }),
    ).toMatchObject({ schema: 'z.object({ n: z.int().min(1).describe("Lots") })' });
  });

  it("refuses a default, and a list with rules in code", () => {
    expect(
      edit('z.object({ n: z.string().default("a") })', "n", { kind: "field-array", array: true }),
    ).toEqual({ refused: "This field has a default value: it is changed in the Code view." });
    expect(
      edit("z.object({ n: z.string().array().refine((all) => all.length > 0) })", "n", {
        kind: "field-array",
        array: false,
      }),
    ).toEqual({ refused: "This array has rules in code: it is changed in the Code view." });
  });
});

describe("making a field one that may be left out", () => {
  it("adds .optional() before its documentation, and takes it away", () => {
    expect(
      edit("z.object({ note: z.string().max(500) })", "note", {
        kind: "field-optional",
        optional: true,
      }),
    ).toMatchObject({
      schema: "z.object({ note: z.string().max(500).optional() })",
      fields: [{ optional: true }],
    });
    expect(
      edit('z.object({ note: z.string().describe("Note") })', "note", {
        kind: "field-optional",
        optional: true,
      }),
    ).toMatchObject({ schema: 'z.object({ note: z.string().optional().describe("Note") })' });
    expect(
      edit('z.object({ tags: z.array(z.string()).optional().describe("Tags") })', "tags", {
        kind: "field-optional",
        optional: false,
      }),
    ).toMatchObject({
      schema: 'z.object({ tags: z.array(z.string()).describe("Tags") })',
      fields: [{ array: true }],
    });
    const required = edit("z.object({ tags: z.string().array().optional() })", "tags", {
      kind: "field-optional",
      optional: false,
    });
    expect(required).toMatchObject({ schema: "z.object({ tags: z.string().array() })" });
    expect("fields" in required && named(required.fields, "tags")?.optional).toBeUndefined();
  });

  it("refuses while a default leaves it out anyway", () => {
    expect(
      edit("z.object({ n: z.int().default(1) })", "n", { kind: "field-optional", optional: false }),
    ).toEqual({
      refused: "This field has a default value: it stays optional as long as it is there.",
    });
  });
});

describe("taking a field off", () => {
  it("takes it with its comma, its line, and leaves an empty schema after the last", () => {
    expect(
      edit("z.object({ a: z.string(), b: z.int() })", "a", { kind: "field-remove" }),
    ).toMatchObject({ schema: "z.object({ b: z.int() })" });
    expect(
      edit("z.object({ a: z.string(), b: z.int() })", "b", { kind: "field-remove" }),
    ).toMatchObject({ schema: "z.object({ a: z.string() })" });
    expect(edit(lines("a: z.string()", "b: z.int()"), "a", { kind: "field-remove" })).toMatchObject(
      { schema: lines("b: z.int()") },
    );
    expect(edit("z.object({ a: z.string() })", "a", { kind: "field-remove" })).toMatchObject({
      schema: "z.object({})",
      fields: [],
    });
  });
});

it("refuses a field whose code changed since it was read", () => {
  const text = eventOf("z.object({ a: z.string() })");
  const field = fieldsOf(text)[0];
  if (!field) throw new Error("No field");
  expect(
    edited(text, { kind: "field-name", at: field.at.from, code: "z.int()", name: "b" }),
  ).toEqual({ refused: "This field is no longer in the code: it has changed since." });
});
