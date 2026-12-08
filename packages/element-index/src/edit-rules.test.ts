import { describe, expect, it } from "vitest";

import { applyChanges, editWorkflow, readFile, type RuleEdit } from "./index";
import type { CodeRule, IndexedEvent, IndexedWorkflow, SchemaShape } from "./types";

// The rules in code of a zod schema (G3, « Contraintes en code »): a `.refine` added to a field or
// to the schema on all its fields, the check and the message of a rule that only checks changed in
// their place, a rule taken off with its line. Each test reads the schema as the editor does,
// makes the edit, and reads the code written again.

const EVENT = "apps/api/src/orders/events/order-placed.event.ts";

const eventOf = (schema: string) => `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPlacedEvent = defineEvent("order.placed", ${schema});
`;

/** A schema on its lines, one field a line. */
const lines = (...fields: string[]) => `z.object({\n${fields.map((f) => `  ${f},`).join("\n")}\n})`;

const shapeOf = (text: string, path = EVENT): SchemaShape | undefined => {
  const [element] = readFile(path, text).elements;
  return element?.kind === "event"
    ? (element as IndexedEvent).schema
    : (element as IndexedWorkflow | undefined)?.input;
};

/** The schema of the event in its text. */
const schemaIn = (text: string) =>
  text.slice(text.indexOf('"order.placed", ') + 16, text.lastIndexOf(");"));

/** The rules of the field `name`, or of the schema on all its fields, as read. */
const rulesOf = (shape: SchemaShape | undefined, name?: string): CodeRule[] =>
  (name === undefined ? shape?.rules : shape?.fields.find((field) => field.name === name)?.rules) ??
  [];

/** The text an edit gives, or its refusal. */
function edited(text: string, edit: RuleEdit, path = EVENT) {
  const result = editWorkflow(path, text, edit);
  return "refused" in result ? result : { text: applyChanges(text, result.changes) };
}

/** Adds a rule to the field `name` of the schema, or to the schema: its schema written again. */
function add(schema: string, name: string | undefined, check: string, message = "") {
  const text = eventOf(schema);
  const field = shapeOf(text)?.fields.find((each) => each.name === name);
  const on = name === undefined ? { event: 0 } : field && { at: field.at.from, code: field.code };
  if (!on) throw new Error(`No field ${name}`);
  const result = edited(text, { kind: "rule-add", on, check, message });
  return "refused" in result
    ? result
    : { schema: schemaIn(result.text), rules: rulesOf(shapeOf(result.text), name) };
}

/** Edits the rule `index` of the field `name` (of the schema, without): its schema written again. */
function change(
  schema: string,
  name: string | undefined,
  index: number,
  edit:
    | { kind: "rule-check"; check: string }
    | { kind: "rule-message"; message: string }
    | { kind: "rule-remove" },
) {
  const text = eventOf(schema);
  const rule = rulesOf(shapeOf(text), name)[index];
  if (!rule) throw new Error(`No rule ${index} of ${name}`);
  const result = edited(text, { ...edit, at: rule.at.from, code: rule.code });
  return "refused" in result
    ? result
    : { schema: schemaIn(result.text), rules: rulesOf(shapeOf(result.text), name) };
}

describe("adding a rule in code", () => {
  it("adds a refine to a field, before how it is given, with its message or none (G3)", () => {
    expect(
      add("z.object({ n: z.int().min(1).optional() })", "n", " (n) => n % 2 === 0 ", "Un pair"),
    ).toMatchObject({
      schema: 'z.object({ n: z.int().min(1).refine((n) => n % 2 === 0, "Un pair").optional() })',
      rules: [{ name: "refine", check: "(n) => n % 2 === 0", message: "Un pair" }],
    });
    // On a list, it checks the list.
    expect(
      add("z.object({ tags: z.array(z.string()).min(1) })", "tags", "(tags) => tags.length < 10"),
    ).toMatchObject({
      schema: "z.object({ tags: z.array(z.string()).min(1).refine((tags) => tags.length < 10) })",
      rules: [{ check: "(tags) => tags.length < 10" }],
    });
    expect(
      add(lines('n: z\n    .string()\n    .min(3)\n    .describe("Nom")'), "n", "isName"),
    ).toMatchObject({
      schema: lines('n: z\n    .string()\n    .min(3)\n    .refine(isName)\n    .describe("Nom")'),
      rules: [{ name: "isName", check: "isName" }],
    });
  });

  it("adds a refine on all the fields of the schema, after its own (G3)", () => {
    expect(
      add(
        'z.object({ start: z.date(), end: z.date() }).refine(isOpen).describe("Période")',
        undefined,
        "(value) => value.end > value.start",
        "La fin après le début",
      ),
    ).toMatchObject({
      schema:
        'z.object({ start: z.date(), end: z.date() }).refine(isOpen).refine((value) => value.end > value.start, "La fin après le début").describe("Période")',
      rules: [{ name: "isOpen" }, { name: "refine", check: "(value) => value.end > value.start" }],
    });
    // The input of a workflow, in a constant of its file.
    const path = "apps/api/src/ops/workflows/sync.workflow.ts";
    const text = `import { defineWorkflow } from "@repo/workflow";
import { z } from "zod";

const syncInput = z.object({ from: z.date(), to: z.date() });

export const syncWorkflow = defineWorkflow({
  slug: "sync",
  trigger: { type: "manual" },
  input: syncInput,
  run: async (_ctx, input) => input,
});
`;
    const result = edited(
      text,
      { kind: "rule-add", on: { workflow: 0 }, check: "isRange", message: "" },
      path,
    );
    expect("text" in result && result.text).toContain(
      "const syncInput = z.object({ from: z.date(), to: z.date() }).refine(isRange);",
    );
    expect("text" in result && rulesOf(shapeOf(result.text, path))).toMatchObject([
      { name: "isRange" },
    ]);
  });
});

describe("changing a rule in code", () => {
  it("changes the check of a rule that only checks, in its place, its message kept (G3)", () => {
    const schema = 'z.object({ day: z.iso.date().refine(isWorkday, "Un jour ouvré").optional() })';
    expect(change(schema, "day", 0, { kind: "rule-check", check: "isOpenDay" })).toMatchObject({
      schema: 'z.object({ day: z.iso.date().refine(isOpenDay, "Un jour ouvré").optional() })',
      rules: [{ name: "isOpenDay", message: "Un jour ouvré" }],
    });
    expect(
      change("z.object({ n: z.int().superRefine((n, context) => check(n, context)) })", "n", 0, {
        kind: "rule-check",
        check: "checkCount",
      }),
    ).toMatchObject({ schema: "z.object({ n: z.int().superRefine(checkCount) })" });
    // The same check changes nothing.
    const text = eventOf(schema);
    const [rule] = rulesOf(shapeOf(text), "day");
    if (!rule) throw new Error("No rule");
    expect(
      editWorkflow(EVENT, text, {
        kind: "rule-check",
        at: rule.at.from,
        code: rule.code,
        check: " isWorkday ",
      }),
    ).toEqual({ changes: [] });
  });

  it("writes the message of a refine, changes it, and takes it off when it is emptied (G3)", () => {
    const message = (schema: string, text: string) =>
      change(schema, "day", 0, { kind: "rule-message", message: text });
    expect(message("z.object({ day: z.iso.date().refine(isWorkday) })", "Ouvré")).toMatchObject({
      schema: 'z.object({ day: z.iso.date().refine(isWorkday, "Ouvré") })',
      rules: [{ message: "Ouvré" }],
    });
    expect(
      message('z.object({ day: z.iso.date().refine(isWorkday, "Ouvré") })', ' Un "vrai" jour '),
    ).toMatchObject({
      schema: 'z.object({ day: z.iso.date().refine(isWorkday, "Un \\"vrai\\" jour") })',
      rules: [{ message: 'Un "vrai" jour' }],
    });
    expect(message('z.object({ day: z.iso.date().refine(isWorkday, "Ouvré") })', "")).toMatchObject(
      {
        schema: "z.object({ day: z.iso.date().refine(isWorkday) })",
        rules: [{ check: "isWorkday" }],
      },
    );
    // On its lines, a trailing comma kept.
    expect(
      message(
        lines('day: z.iso.date().refine(\n    (day) => isWorkday(day),\n    "Ouvré",\n  )'),
        "",
      ),
    ).toMatchObject({
      schema: lines("day: z.iso.date().refine(\n    (day) => isWorkday(day),\n  )"),
    });
  });

  it("takes off a rule that only checks, with its line, and one on all the fields (G3)", () => {
    expect(
      change(lines("day: z.iso\n    .date()\n    .refine(isWorkday)\n    .optional()"), "day", 0, {
        kind: "rule-remove",
      }),
    ).toMatchObject({ schema: lines("day: z.iso\n    .date()\n    .optional()"), rules: [] });
    expect(
      change(
        "z.object({ a: z.int(), b: z.int() }).refine(isSorted).refine(isSmall)",
        undefined,
        1,
        {
          kind: "rule-remove",
        },
      ),
    ).toMatchObject({
      schema: "z.object({ a: z.int(), b: z.int() }).refine(isSorted)",
      rules: [{ name: "isSorted" }],
    });
  });

  it("refuses a check that is no expression, a rule that changes the value, a message in code (G3)", () => {
    const schema =
      'z.object({ name: z.string().trim(), day: z.iso.date().refine(isWorkday, { message: "Ouvré" }), n: z.int().superRefine(check) })';
    for (const check of ["isWorkday)", "", "a; b"]) {
      expect(change(schema, "day", 0, { kind: "rule-check", check })).toEqual({
        refused: "Cette règle ne se lit pas comme une expression.",
      });
    }
    expect(add(schema, "day", "isWorkday)")).toEqual({
      refused: "Cette règle ne se lit pas comme une expression.",
    });
    for (const edit of [
      { kind: "rule-check", check: "isName" },
      { kind: "rule-message", message: "Nom" },
      { kind: "rule-remove" },
    ] as const) {
      expect(change(schema, "name", 0, edit)).toEqual({
        refused: "Cette règle change la valeur : elle se change dans la vue Code.",
      });
    }
    expect(change(schema, "day", 0, { kind: "rule-message", message: "Ouvert" })).toEqual({
      refused: "Son message est écrit en code : il se change dans la vue Code.",
    });
    expect(change(schema, "n", 0, { kind: "rule-message", message: "Pair" })).toEqual({
      refused: "Un .superRefine dit ses messages dans son code : il se change dans la vue Code.",
    });
  });

  it("refuses a rule whose code changed since it was read, and a field or a schema in code (G3)", () => {
    const text = eventOf('z.object({ day: z.iso.date().refine(isWorkday, "Ouvré") })');
    const [rule] = rulesOf(shapeOf(text), "day");
    if (!rule) throw new Error("No rule");
    const moved = text.replace("z.object({ day", "z.object({  day");
    expect(
      editWorkflow(EVENT, moved, { kind: "rule-remove", at: rule.at.from, code: rule.code }),
    ).toEqual({ refused: "Cette règle n'est plus dans le code : elle a changé depuis." });
    expect(add("z.object({ n: z.union([z.int(), z.string()]) })", "n", "isSmall")).toEqual({
      refused: "Ce champ s'écrit en code : il se change dans la vue Code.",
    });
    expect(
      edited(eventOf("z.object({ ...base.shape, n: z.int() })"), {
        kind: "rule-add",
        on: { event: 0 },
        check: "isSmall",
        message: "",
      }),
    ).toEqual({
      refused: "Ce schéma ne se lit pas champ par champ : ses règles s'ajoutent dans la vue Code.",
    });
  });
});
