import { describe, expect, it } from "vitest";

import {
  applyChanges,
  constraintsOf,
  editFieldConstraints,
  type FieldConstraints,
  readFile,
} from "./index";
import type { IndexedEvent } from "./types";

// The writer of zod (G3 of the big test): the constraints the popover « Contraintes · champ » sets,
// written in the code of the field. Each test reads a field as the editor does, changes its
// constraints, and reads the code written again: it must say what was asked, and nothing else of
// the field may change.

const EVENT = "apps/api/src/orders/events/order-placed.event.ts";

const eventText = (shape: string) => `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPlacedEvent = defineEvent("order.placed", z.object({
${shape}
}));
`;

const fieldsOf = (text: string) =>
  (readFile(EVENT, text).elements[0] as IndexedEvent).schema?.fields ?? [];

/**
 * Changes the constraints of the field `name` (in `parent`) of an event whose schema holds
 * `shape`: the zod written and the constraints read again from it, or the refusal.
 */
function constrain(
  shape: string,
  name: string,
  change: (current: FieldConstraints) => FieldConstraints,
  parent?: string,
) {
  const text = eventText(shape);
  const field = fieldsOf(text).find((each) => each.name === name && each.parent === parent);
  if (!field) throw new Error(`No field ${name}`);
  const result = editFieldConstraints(EVENT, text, {
    at: field.at.from,
    code: field.code,
    constraints: change(constraintsOf(field)),
  });
  if ("refused" in result) return result;
  const written = applyChanges(text, result.changes);
  const again = fieldsOf(written).find((each) => each.name === name && each.parent === parent);
  return {
    code: result.code,
    read: again && constraintsOf(again),
    changes: result.changes,
    text: written,
  };
}

describe("writing the constraints of a field", () => {
  it("gives a number its bounds, makes it whole and a multiple, in zod 4's words", () => {
    const wanted: FieldConstraints = {
      min: { value: 1 },
      max: { value: 100 },
      int: true,
      multipleOf: 5,
    };
    const result = constrain("  quantity: z.number(),", "quantity", () => wanted);
    expect(result).toMatchObject({
      code: "z.int().min(1).max(100).multipleOf(5)",
      read: wanted,
    });
  });

  it("gives a text its format, its length and its pattern", () => {
    const wanted: FieldConstraints = {
      format: "email",
      min: { value: 3 },
      max: { value: 80 },
    };
    expect(constrain("  contact: z.string(),", "contact", () => wanted)).toMatchObject({
      code: "z.email().min(3).max(80)",
      read: wanted,
    });
    const pattern: FieldConstraints = { pattern: "/^[A-Z]{3}$/i" };
    expect(constrain("  code: z.string(),", "code", () => pattern)).toMatchObject({
      code: "z.string().regex(/^[A-Z]{3}$/i)",
      read: pattern,
    });
  });

  it("writes each format the popover offers with its constructor, and back to a plain text", () => {
    const formats: [string, string][] = [
      ["email", "z.email()"],
      ["url", "z.url()"],
      ["uuid", "z.uuid()"],
      ["date", "z.iso.date()"],
      ["datetime", "z.iso.datetime()"],
      ["ip", "z.ipv4()"],
    ];
    for (const [format, code] of formats) {
      expect(constrain("  value: z.string(),", "value", () => ({ format }))).toMatchObject({
        code,
        read: { format },
      });
    }
    expect(constrain("  value: z.iso.datetime(),", "value", () => ({}))).toMatchObject({
      code: "z.string()",
      read: {},
    });
  });

  it("changes only the constraint that changes: a message, a rule in code, the rest stay", () => {
    const result = constrain(
      '  name: z.string().trim().min(1, "Au moins un caractère").refine(isName, "Un nom"),',
      "name",
      (current) => ({ ...current, min: { value: 2 }, max: { value: 40 } }),
    );
    expect(result).toMatchObject({
      code: 'z.string().trim().min(2, "Au moins un caractère").refine(isName, "Un nom").max(40)',
      read: { min: { value: 2 }, max: { value: 40 } },
    });
  });

  it("puts a new constraint before what makes the field optional, gives it a default or says it", () => {
    expect(
      constrain('  quantity: z.int().min(1).default(1).describe("Combien"),', "quantity", (c) => ({
        ...c,
        max: { value: 20 },
      })),
    ).toMatchObject({ code: 'z.int().min(1).max(20).default(1).describe("Combien")' });
    expect(
      constrain("  note: z.string().optional(),", "note", () => ({ max: { value: 80 } })),
    ).toMatchObject({ code: "z.string().max(80).optional()" });
  });

  it("takes a constraint away with its method, and a whole number back to a number", () => {
    expect(
      constrain("  amount: z.int().positive().max(10),", "amount", (current) => ({
        max: current.max,
      })),
    ).toMatchObject({ code: "z.number().max(10)", read: { max: { value: 10 } } });
    expect(
      constrain("  amount: z.number().int().min(0),", "amount", () => ({ min: { value: 0 } })),
    ).toMatchObject({ code: "z.number().min(0)", read: { min: { value: 0 } } });
  });

  it("writes a bound in the method the code uses for it, strict or not", () => {
    expect(
      constrain("  ratio: z.number().gte(-1).lt(1),", "ratio", () => ({
        min: { value: -2 },
        max: { value: 2, exclusive: true },
      })),
    ).toMatchObject({ code: "z.number().gte(-2).lt(2)" });
    expect(
      constrain("  price: z.number(),", "price", () => ({ min: { value: 0, exclusive: true } })),
    ).toMatchObject({
      code: "z.number().positive()",
      read: { min: { value: 0, exclusive: true } },
    });
    expect(
      constrain("  price: z.number().positive(),", "price", () => ({ min: { value: 1 } })),
    ).toMatchObject({ code: "z.number().min(1)" });
  });

  it("moves a format said by an old method to its constructor", () => {
    expect(
      constrain("  site: z.string().email().max(80),", "site", (c) => ({ ...c, format: "url" })),
    ).toMatchObject({ code: "z.url().max(80)", read: { format: "url", max: { value: 80 } } });
    expect(constrain("  site: z.string().email(),", "site", () => ({}))).toMatchObject({
      code: "z.string()",
    });
  });

  it("splits a length when its bounds part, and keeps it while they are one", () => {
    expect(
      constrain("  pin: z.string().length(4),", "pin", () => ({
        min: { value: 2 },
        max: { value: 4 },
      })),
    ).toMatchObject({ code: "z.string().min(2).max(4)" });
    expect(
      constrain('  pin: z.string().length(4, "Quatre chiffres"),', "pin", () => ({
        min: { value: 6 },
        max: { value: 6 },
      })),
    ).toMatchObject({ code: 'z.string().length(6, "Quatre chiffres")' });
  });

  it("bounds the elements of a list and its values, written either way", () => {
    expect(
      constrain("  tags: z.array(z.string().min(3)).min(1),", "tags", (current) => ({
        ...current,
        max: { value: 10 },
        items: { min: 1, max: 5 },
      })),
    ).toMatchObject({
      code: "z.array(z.string().min(3).max(10)).min(1).max(5)",
      read: { min: { value: 3 }, max: { value: 10 }, items: { min: 1, max: 5 } },
    });
    expect(
      constrain("  tags: z.string().array().nonempty(),", "tags", () => ({
        min: { value: 1 },
        items: { min: 2 },
      })),
    ).toMatchObject({
      code: "z.string().min(1).array().min(2)",
      read: { min: { value: 1 }, items: { min: 2 } },
    });
    expect(
      constrain("  tags: z.string().array(),", "tags", () => ({ items: { max: 3 } })),
    ).toMatchObject({ code: "z.string().array().max(3)", read: { items: { max: 3 } } });
  });

  it("writes « Sans doublon » at the end of a list, after a bound added with it", () => {
    expect(
      constrain("  tags: z.array(z.string()).min(1).optional(),", "tags", (current) => ({
        ...current,
        items: { ...current.items, unique: true },
      })),
    ).toMatchObject({
      code: 'z.array(z.string()).min(1).refine((items) => new Set(items).size === items.length, "Expected no duplicates").optional()',
      read: { items: { min: 1, unique: true } },
    });
    expect(
      constrain("  codes: z.int().array(),", "codes", (current) => ({
        ...current,
        items: { max: 5, unique: true },
      })),
    ).toMatchObject({
      code: 'z.int().array().max(5).refine((items) => new Set(items).size === items.length, "Expected no duplicates")',
      read: { int: true, items: { max: 5, unique: true } },
    });
    expect(
      constrain("  tags: z\n    .array(z.string())\n    .min(1),", "tags", (current) => ({
        ...current,
        items: { ...current.items, unique: true },
      })),
    ).toMatchObject({
      code: 'z\n    .array(z.string())\n    .min(1)\n    .refine((items) => new Set(items).size === items.length, "Expected no duplicates")',
    });
  });

  it("takes « Sans doublon » away, and keeps it as written while it stays", () => {
    const own = '.refine((tags) => new Set(tags).size === tags.length, "Deux fois le même")';
    expect(
      constrain(`  tags: z\n    .array(z.string())\n    ${own}\n    .max(3),`, "tags", () => ({
        items: { max: 3 },
      })),
    ).toMatchObject({
      code: "z\n    .array(z.string())\n    .max(3)",
      read: { items: { max: 3 } },
    });
    // A bound goes where it was, in its place.
    expect(
      constrain(
        '  tags: z.array(z.string()).refine((items) => new Set(items).size === items.length, "Expected no duplicates"),',
        "tags",
        () => ({ items: { min: 1 } }),
      ),
    ).toMatchObject({ code: "z.array(z.string()).min(1)", read: { items: { min: 1 } } });
    expect(
      constrain(`  tags: z.array(z.string())${own}.max(3),`, "tags", () => ({
        items: { max: 5, unique: true },
      })),
    ).toMatchObject({ code: `z.array(z.string())${own}.max(5)` });
  });

  it("bounds a date after and before a day or a moment, each included", () => {
    expect(
      constrain("  shipped_at: z.date().optional(),", "shipped_at", () => ({
        after: "2026-01-01",
        before: "2026-12-31T23:59:59Z",
      })),
    ).toMatchObject({
      code: 'z.date().min(new Date("2026-01-01")).max(new Date("2026-12-31T23:59:59Z")).optional()',
      read: { after: "2026-01-01", before: "2026-12-31T23:59:59Z" },
    });
    // Changed in its place with its message, taken away with its method.
    expect(
      constrain(
        '  shipped_at: z.date().min(new Date("2026-01-01"), "Trop tôt").max(new Date("2026-06-30")),',
        "shipped_at",
        () => ({ after: "2026-03-01T09:30:00+01:00" }),
      ),
    ).toMatchObject({
      code: 'z.date().min(new Date("2026-03-01T09:30:00+01:00"), "Trop tôt")',
      read: { after: "2026-03-01T09:30:00+01:00" },
    });
    // One day for both: it is in.
    expect(
      constrain("  days: z.array(z.date()),", "days", () => ({
        after: "2026-01-01",
        before: "2026-01-01",
      })),
    ).toMatchObject({
      code: 'z.array(z.date().min(new Date("2026-01-01")).max(new Date("2026-01-01")))',
    });
  });

  it("writes the field of an object in a list where it is", () => {
    const result = constrain(
      "  items: z.array(z.object({ product_id: z.uuid(), quantity: z.int().min(1) })),",
      "quantity",
      (current) => ({ ...current, max: { value: 20 } }),
      "items[]",
    );
    expect(result).toMatchObject({
      code: "z.int().min(1).max(20)",
      read: { int: true, min: { value: 1 }, max: { value: 20 } },
    });
  });

  it("keeps a chain written on several lines on several lines", () => {
    const result = constrain("  note: z\n    .string()\n    .min(3),", "note", (current) => ({
      ...current,
      max: { value: 80 },
    }));
    expect(result).toMatchObject({ code: "z\n    .string()\n    .min(3)\n    .max(80)" });
  });

  it("writes the values of a list of values", () => {
    expect(
      constrain('  priority: z.enum(["low", "high"]),', "priority", () => ({
        values: ["low", "normal", "high"],
      })),
    ).toMatchObject({
      code: 'z.enum(["low", "normal", "high"])',
      read: { values: ["low", "normal", "high"] },
    });
  });

  it("makes a coerced number whole with its method, as zod has no coerced z.int()", () => {
    expect(constrain("  stock: z.coerce.number(),", "stock", () => ({ int: true }))).toMatchObject({
      code: "z.coerce.number().int()",
      read: { int: true },
    });
  });

  it("changes nothing when nothing changes", () => {
    const shape = '  quantity: z.int().min(1, "Au moins un"),';
    expect(constrain(shape, "quantity", (current) => current)).toMatchObject({
      code: 'z.int().min(1, "Au moins un")',
      changes: [],
    });
  });

  it("refuses constraints no code can hold", () => {
    const refused = (shape: string, name: string, constraints: FieldConstraints) =>
      constrain(shape, name, () => constraints);
    expect(refused("  n: z.number(),", "n", { min: { value: 5 }, max: { value: 1 } })).toEqual({
      refused: "Le minimum dépasse le maximum.",
    });
    expect(
      refused("  n: z.number(),", "n", {
        min: { value: 1, exclusive: true },
        max: { value: 1 },
      }),
    ).toEqual({ refused: "Le minimum dépasse le maximum." });
    expect(refused("  t: z.string(),", "t", { min: { value: -1 } })).toEqual({
      refused: "Une longueur est un nombre entier, positif ou nul.",
    });
    expect(refused("  t: z.string(),", "t", { max: { value: 2.5 } })).toEqual({
      refused: "Une longueur est un nombre entier, positif ou nul.",
    });
    expect(refused("  t: z.string(),", "t", { pattern: "^[a-z" })).toEqual({
      refused: "Ce motif n'est pas une expression régulière : /^[A-Z]{3}$/.",
    });
    expect(refused("  t: z.string(),", "t", { pattern: "/[a-z/" })).toEqual({
      refused: "Ce motif n'est pas une expression régulière : /^[A-Z]{3}$/.",
    });
    expect(refused("  t: z.string(),", "t", { format: "phone" })).toEqual({
      refused: "L'outil n'écrit pas le format « phone ».",
    });
    expect(refused("  n: z.number(),", "n", { multipleOf: 0 })).toEqual({
      refused: "Un multiple se donne par un nombre positif.",
    });
    expect(refused("  n: z.number(),", "n", { min: { value: Number.NaN } })).toEqual({
      refused: "Une contrainte se donne par un nombre.",
    });
    expect(refused('  p: z.enum(["a"]),', "p", { values: [] })).toEqual({
      refused: "Une liste de valeurs en a au moins une.",
    });
    expect(refused('  p: z.enum(["a"]),', "p", { values: ["a", "a"] })).toEqual({
      refused: "Chaque valeur de la liste est unique.",
    });
    expect(refused('  p: z.enum(["a"]),', "p", { values: ["a", ""] })).toEqual({
      refused: "Une valeur de la liste n'est pas vide.",
    });
    for (const day of ["2026-02-31", "31/01/2026", "2026-01-31T09:00", "2026-1-31", ""]) {
      expect(refused("  d: z.date(),", "d", { after: day })).toEqual({
        refused: "Une date s'écrit 2026-01-31, ou 2026-01-31T09:00:00Z.",
      });
    }
    expect(refused("  d: z.date(),", "d", { after: "2026-06-01", before: "2026-01-01" })).toEqual({
      refused: "La date « Après » dépasse la date « Avant ».",
    });
    // Moments, not texts: 01:00 at +02:00 is 23:00 the day before in UTC.
    expect(
      refused("  d: z.date(),", "d", {
        after: "2025-12-31T23:30:00Z",
        before: "2026-01-01T01:00:00+02:00",
      }),
    ).toEqual({ refused: "La date « Après » dépasse la date « Avant »." });
    for (const list of ["z.array(z.date())", "z.array(z.object({ a: z.string() }))"]) {
      expect(refused(`  l: ${list},`, "l", { items: { unique: true } })).toEqual({
        refused:
          "« Sans doublon » compare des textes, des nombres, des valeurs ou des booléens : cette liste se vérifie dans la vue Code.",
      });
    }
  });

  it("refuses a constraint the type of the field does not take", () => {
    expect(constrain("  active: z.boolean(),", "active", () => ({ min: { value: 1 } }))).toEqual({
      refused: "Ce type de champ n'a pas cette contrainte : elle s'écrit dans la vue Code.",
    });
    expect(constrain("  note: z.string(),", "note", () => ({ items: { min: 1 } }))).toEqual({
      refused: "Ce champ n'est pas un tableau : il n'a pas de nombre d'éléments.",
    });
    expect(
      constrain("  note: z.string(),", "note", () => ({ min: { value: 1, exclusive: true } })),
    ).toEqual({ refused: "Une longueur se borne au nombre près." });
    expect(constrain("  note: z.iso.date(),", "note", () => ({ after: "2026-01-01" }))).toEqual({
      refused: "Ce type de champ n'a pas cette contrainte : elle s'écrit dans la vue Code.",
    });
    expect(constrain("  note: z.string(),", "note", () => ({ items: { unique: true } }))).toEqual({
      refused: "Ce champ n'est pas un tableau : il n'a pas de nombre d'éléments.",
    });
  });

  it("leaves to the Code view what it does not write", () => {
    expect(
      constrain("  amount: z.union([z.int(), z.string()]),", "amount", () => ({ int: true })),
    ).toEqual({
      refused: "Ce champ s'écrit en code : ses contraintes se changent dans la vue Code.",
    });
    expect(
      constrain("  note: z.optional(z.string()),", "note", () => ({ max: { value: 3 } })),
    ).toEqual({
      refused: "Ce champ est écrit z.optional(…) : ses contraintes se changent dans la vue Code.",
    });
    expect(constrain("  site: z.coerce.string(),", "site", () => ({ format: "url" }))).toEqual({
      refused: "Ce champ est écrit z.coerce : son type se change dans la vue Code.",
    });
    expect(constrain("  count: z.uint32(),", "count", () => ({}))).toEqual({
      refused: "z.uint32() borne aussi le nombre : changez-le dans la vue Code.",
    });
    expect(constrain("  status: z.enum(Status),", "status", () => ({ values: ["open"] }))).toEqual({
      refused:
        "Ces valeurs ne sont pas écrites telles quelles : elles se changent dans la vue Code.",
    });
  });

  it("refuses a field whose code changed since it was read", () => {
    const text = eventText("  quantity: z.int().min(1),");
    const [field] = fieldsOf(text);
    if (!field) throw new Error("No field");
    const changed = text.replace("z.int().min(1)", "z.int().min(2)");
    expect(
      editFieldConstraints(EVENT, changed, {
        at: field.at.from,
        code: field.code,
        constraints: { int: true },
      }),
    ).toEqual({ refused: "Ce champ n'est plus dans le code : il a changé depuis." });
    expect(
      editFieldConstraints(EVENT, text, {
        at: field.at.from + 1,
        code: field.code,
        constraints: {},
      }),
    ).toEqual({ refused: "Ce champ n'est plus dans le code : il a changé depuis." });
  });

  // Two bounds typed in a row: the second left with the field as it was before the first was
  // written, and was refused (test of 2026-12-13, J24).
  it("writes over a field changed since what a change changes, given what it was composed from (J24)", () => {
    const text = eventText("  hours: z.number(),");
    const [field] = fieldsOf(text);
    if (!field) throw new Error("No field");
    const composed = (now: string, from: FieldConstraints, constraints: FieldConstraints) =>
      editFieldConstraints(EVENT, text.replace("z.number()", now), {
        at: field.at.from,
        code: field.code,
        from,
        constraints,
      });
    // The minimum landed first: the maximum is written beside it.
    expect(composed("z.number().min(0.25)", {}, { max: { value: 12 } })).toMatchObject({
      code: "z.number().min(0.25).max(12)",
    });
    // What the change takes off goes; what it leaves as it found it stays as the field says now.
    expect(
      composed(
        "z.number().min(0.25).max(12)",
        { min: { value: 1 }, max: { value: 12 } },
        { max: { value: 12 } },
      ),
    ).toMatchObject({ code: "z.number().max(12)" });
    // Changed again by the change itself: its own value wins.
    expect(
      composed("z.number().min(0.25)", { min: { value: 1 } }, { min: { value: 2 } }),
    ).toMatchObject({ code: "z.number().min(2)" });

    // The bounds of a list, one by one.
    const list = eventText("  tags: z.array(z.string()),");
    const [tags] = fieldsOf(list);
    if (!tags) throw new Error("No field");
    expect(
      editFieldConstraints(
        EVENT,
        list.replace("z.array(z.string())", "z.array(z.string()).min(1)"),
        {
          at: tags.at.from,
          code: tags.code,
          from: {},
          constraints: { items: { max: 5 } },
        },
      ),
    ).toMatchObject({ code: "z.array(z.string()).min(1).max(5)" });
  });
});
