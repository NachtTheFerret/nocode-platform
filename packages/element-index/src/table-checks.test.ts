// The constraints of a column (gardening test of 2026-12-13, J23: nothing kept hours from being
// negative): those of a field (G3), written as the checks of its table, which every write meets,
// read back as the popover gave them; a check written otherwise stays the code's.
import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow } from "./edit";
import { readFile } from "./read-file";
import type { ColumnConstraints } from "./table-checks";
import type { IndexedTable } from "./types";

const PATH = "packages/db/src/tables/heures.table.ts";

const heures = `import { sql } from "drizzle-orm";
import { date, integer, numeric, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const heuresTable = snakeCase.table("heures", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  heures: numeric({ mode: "number" }).notNull(),
  taux: integer(),
  code: text(),
  jour: date({ mode: "string" }),
  saisie: timestamp({ withTimezone: true }),
  tags: text().array(),
  statut: text({ enum: ["prévu", "fait"] }),
  actif: text(),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`;

/** The same table, its last brace given a third argument; its import, too long, on lines. */
const withChecks = (...checks: string[]) =>
  heures
    .replace(
      'import { date, integer, numeric, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";',
      `import {\n${["check", "date", "integer", "numeric", "snakeCase", "text", "timestamp", "uuid"].map((name) => `  ${name},\n`).join("")}} from "drizzle-orm/pg-core";`,
    )
    .replace(
      /\n\}\);\n$/,
      `\n}, (table) => [\n${checks.map((check) => `  ${check},\n`).join("")}]);\n`,
    );

function tableOf(text: string) {
  return readFile(PATH, text).elements[0] as IndexedTable;
}

function columnOf(text: string, name: string) {
  const column = tableOf(text).columns.find((each) => each.name === name);
  if (!column) throw new Error(`No column ${name}`);
  return column;
}

/** The text once the edit is made; refused, why. */
function edited(text: string, edit: Edit) {
  const result = editWorkflow(PATH, text, edit);
  if ("refused" in result) throw new Error(result.refused);
  const after = applyChanges(text, result.changes);
  expect(readFile(PATH, after).problems).toEqual([]);
  return after;
}

const refusal = (text: string, edit: Edit) => {
  const result = editWorkflow(PATH, text, edit);
  return "refused" in result ? result.refused : undefined;
};

/** The constraints of a column of the first table; composed from `from` when it is given. */
const constrained = (
  column: string,
  constraints: ColumnConstraints,
  from?: ColumnConstraints,
): Edit => ({
  kind: "column-constraints",
  table: 0,
  column,
  constraints,
  ...(from ? { from } : {}),
});

describe("the constraints of a column", () => {
  it("are written as checks of its table, named after the column, check imported", () => {
    const after = edited(
      heures,
      constrained("heures", { min: { value: 0 }, max: { value: 12 }, multipleOf: 0.25 }),
    );
    expect(after).toBe(
      withChecks(
        'check("heures_min", sql`${table.heures} >= 0`)',
        'check("heures_max", sql`${table.heures} <= 12`)',
        'check("heures_multiple_of", sql`${table.heures} % 0.25 = 0`)',
      ),
    );
    expect(columnOf(after, "heures").constraints).toEqual({
      min: { value: 0 },
      max: { value: 12 },
      multipleOf: 0.25,
    });
  });

  it.each<[column: string, constraints: ColumnConstraints, sql: string[]]>([
    [
      "taux",
      { min: { value: 0, exclusive: true }, max: { value: 200, exclusive: true } },
      ["${table.taux} > 0", "${table.taux} < 200"],
    ],
    // A backslash, a quote and a backquote of the pattern, as Postgres and the template read them.
    [
      "code",
      { min: { value: 3 }, max: { value: 10 }, pattern: "/^[A-Z]{3}\\d+'s`$/i" },
      [
        "char_length(${table.code}) >= 3",
        "char_length(${table.code}) <= 10",
        "${table.code} ~* '^[A-Z]{3}\\\\d+''s\\`$'",
      ],
    ],
    [
      "jour",
      { after: "2026-01-01", before: "2026-12-31" },
      ["${table.jour} >= '2026-01-01'", "${table.jour} <= '2026-12-31'"],
    ],
    [
      "saisie",
      { after: "2026-01-01T08:00:00+01:00" },
      ["${table.saisie} >= '2026-01-01T08:00:00+01:00'"],
    ],
    [
      "tags",
      { items: { min: 1, max: 5 } },
      ["cardinality(${table.tags}) >= 1", "cardinality(${table.tags}) <= 5"],
    ],
  ])("are read back as they were given: %s", (column, constraints, sql) => {
    const after = edited(heures, constrained(column, constraints));
    for (const each of sql) expect(after).toContain(`sql\`${each}\``);
    expect(columnOf(after, column).constraints).toEqual(constraints);
    expect(tableOf(after).checks).toBeUndefined();
  });

  it("replace the checks the form wrote for the column, and keep those of others and of the code", () => {
    const before = withChecks(
      'check("heures_min", sql`${table.heures} >= 0`)',
      'check("code_max_length", sql`char_length(${table.code}) <= 10`)',
      'check("total_positif", sql`${table.heures} * ${table.taux} >= 0`)',
    );
    const after = edited(before, constrained("heures", { max: { value: 10 } }));
    expect(after).toBe(
      withChecks(
        'check("code_max_length", sql`char_length(${table.code}) <= 10`)',
        'check("total_positif", sql`${table.heures} * ${table.taux} >= 0`)',
        'check("heures_max", sql`${table.heures} <= 10`)',
      ),
    );
    expect(columnOf(after, "heures").constraints).toEqual({ max: { value: 10 } });
    expect(columnOf(after, "code").constraints).toEqual({ max: { value: 10 } });
  });

  it("take the argument off when its last check goes, and check with it", () => {
    const before = withChecks('check("heures_min", sql`${table.heures} >= 0`)');
    expect(edited(before, constrained("heures", {}))).toBe(heures);
    // Nothing to write, nothing written.
    expect(editWorkflow(PATH, heures, constrained("heures", {}))).toEqual({ changes: [] });
  });

  it("leave to the code a check the form does not write, or a second one of a rule", () => {
    const before = withChecks(
      'check("heures_bornees", sql`${table.heures} between 0 and 12`)',
      'check("heures_min", sql`${table.heures} >= 0`)',
      'check("heures_min_bis", sql`${table.heures} >= 1`)',
      "check(\"statut_connu\", sql`${table.statut} <> ''`)",
    );
    expect(columnOf(before, "heures").constraints).toEqual({ min: { value: 0 } });
    expect(columnOf(before, "statut").constraints).toBeUndefined();
    expect(tableOf(before).checks?.map((check) => check.name)).toEqual([
      "heures_bornees",
      "heures_min_bis",
      "statut_connu",
    ]);
    expect(tableOf(before).checks?.[0]?.code).toBe(
      'check("heures_bornees", sql`${table.heures} between 0 and 12`)',
    );
  });

  it("are refused when the column's type does not take them, or when no value could pass", () => {
    expect(refusal(heures, constrained("heures", { pattern: "/^1/" }))).toBe(
      "Une colonne de type nombre décimal ne prend pas cette contrainte (heures).",
    );
    expect(refusal(heures, constrained("statut", { min: { value: 1 } }))).toBe(
      "La colonne statut ne prend pas de contrainte ici : écrivez-la dans la vue Code.",
    );
    expect(refusal(heures, constrained("heures", { min: { value: 5 }, max: { value: 2 } }))).toBe(
      "Le minimum dépasse le maximum : aucune valeur ne passerait.",
    );
    expect(refusal(heures, constrained("code", { max: { value: 2.5 } }))).toBe(
      "Une longueur est un nombre entier, 0 ou plus, compris.",
    );
    expect(refusal(heures, constrained("code", { pattern: "/a/g" }))).toBe(
      "Seul le drapeau i (sans tenir compte de la casse) passe dans la base.",
    );
    expect(refusal(heures, constrained("code", { pattern: "/(/" }))).toBe(
      "L'expression /(/ ne se lit pas.",
    );
    expect(refusal(heures, constrained("jour", { after: "2026-02-30" }))).toBe(
      "2026-02-30 n'est pas un jour (2026-01-31).",
    );
    expect(refusal(heures, constrained("jour", { after: "2026-01-01T08:00:00Z" }))).toBe(
      "2026-01-01T08:00:00Z n'est pas un jour (2026-01-31).",
    );
    expect(refusal(heures, constrained("taux", { multipleOf: 0 }))).toBe(
      "« Multiple de » est un nombre plus grand que 0.",
    );
    expect(refusal(heures, constrained("tags", { min: { value: 1 } }))).toBe(
      "Une colonne qui tient une liste ne prend que son nombre d'éléments (tags).",
    );
  });

  // The first adds `check` to the imports, which go on lines: the column moved since the second
  // was composed, from what the column said before the first (J24 of a field, on a column).
  it("write over what the column says now only what they change, two typed in a row", () => {
    const first = edited(heures, constrained("heures", { min: { value: 0 } }, {}));
    const second = edited(first, constrained("heures", { max: { value: 12 } }, {}));
    expect(columnOf(second, "heures").constraints).toEqual({
      min: { value: 0 },
      max: { value: 12 },
    });
    // Taken off from what it said then: the other stays.
    const third = edited(second, constrained("heures", {}, { min: { value: 0 } }));
    expect(columnOf(third, "heures").constraints).toEqual({ max: { value: 12 } });
  });

  it("are refused on a column the table no longer has", () => {
    expect(refusal(heures, constrained("absente", { min: { value: 0 } }))).toBe(
      "La colonne absente n'est plus dans cette table : relisez le fichier.",
    );
  });

  it("are refused on a table whose third argument the form does not write", () => {
    const object = heures.replace(
      /\n\}\);\n$/,
      "\n}, (table) => ({ heuresIndex: index().on(table.heures) }));\n",
    );
    expect(refusal(object, constrained("heures", { min: { value: 0 } }))).toBe(
      "Les règles de cette table ne s'écrivent pas comme le formulaire les écrit : changez-les dans la vue Code.",
    );
  });
});

describe("the unique values of a column", () => {
  it("are written as .unique() and taken off, read back as such", () => {
    const unique = edited(heures, {
      kind: "column-unique",
      table: 0,
      column: "code",
      unique: true,
    });
    expect(unique).toBe(heures.replace("  code: text(),", "  code: text().unique(),"));
    expect(columnOf(unique, "code").unique).toBe(true);
    expect(edited(unique, { kind: "column-unique", table: 0, column: "code", unique: false })).toBe(
      heures,
    );
  });

  it("stay to the code on the key of the table", () => {
    expect(refusal(heures, { kind: "column-unique", table: 0, column: "id", unique: true })).toBe(
      "La clé de la table se change dans la vue Code.",
    );
  });
});
