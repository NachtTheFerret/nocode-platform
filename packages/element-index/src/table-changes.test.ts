import { describe, expect, it } from "vitest";

import { readFile } from "./read-file";
import { tableChanges } from "./table-changes";
import type { IndexedTable } from "./types";

// What a change of the tables does to their rows, said before the commit (gardening test of
// 2026-12-15, L5).

const PATH = "packages/db/src/tables/fournisseurs.table.ts";

const IMPORTS = `import { sql } from "drizzle-orm";
import { check, integer, pgEnum, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";
`;

const tables = (code: string, path = PATH) =>
  readFile(path, `${IMPORTS}${code}`).elements.filter(
    (element): element is IndexedTable => element.kind === "table",
  );

const table = (columns: string, { name = "fournisseurs", extras = "" } = {}) =>
  `export const ${name}Table = snakeCase.table("${name}", {\n${columns}\n}${extras});\n`;

const changes = (before: string, after: string) => tableChanges(tables(before), tables(after));

describe("what a change of the tables does to the rows there", () => {
  it("says the column taken out, whose values go", () => {
    expect(
      changes(
        table("id: uuid().primaryKey(), nom: text().notNull(), telephone: text(),"),
        table("id: uuid().primaryKey(), nom: text().notNull(),"),
      ),
    ).toEqual([{ kind: "drop_column", path: PATH, table: "fournisseurs", column: "telephone" }]);
  });

  it("says a column that may be renamed: one goes, another comes, whatever this one asks", () => {
    expect(
      changes(
        table("id: uuid().primaryKey(), stock: integer().notNull(),"),
        table("id: uuid().primaryKey(), quantite_en_stock: integer().notNull(),"),
      ),
    ).toEqual([
      {
        kind: "drop_column",
        path: PATH,
        table: "fournisseurs",
        column: "stock",
        arrives: ["quantite_en_stock"],
      },
    ]);
  });

  it("says the table whose file is deleted", () => {
    expect(changes(table("id: uuid().primaryKey(),"), "")).toEqual([
      { kind: "drop_table", path: PATH, table: "fournisseurs" },
    ]);
  });

  it("says a table that may be renamed", () => {
    expect(
      changes(
        table("id: uuid().primaryKey(),"),
        table("id: uuid().primaryKey(),", { name: "grossistes" }),
      ),
    ).toEqual([{ kind: "drop_table", path: PATH, table: "fournisseurs", arrives: ["grossistes"] }]);
  });

  it("says nothing of a table moved to another file", () => {
    const code = table("id: uuid().primaryKey(), nom: text(),");
    expect(
      tableChanges(
        [...tables(code), ...tables("", "packages/db/src/tables/achats.table.ts")],
        [...tables(""), ...tables(code, "packages/db/src/tables/achats.table.ts")],
      ),
    ).toEqual([]);
  });

  it("says nothing of a table whose name is no longer written as it is", () => {
    const code = table("id: uuid().primaryKey(),");
    expect(changes(code, code.replace('"fournisseurs"', "NOM"))).toEqual([]);
  });

  it("says the value a list no longer takes, not one it takes besides", () => {
    const rayons = (values: string) =>
      `export const rayonEnum = pgEnum("rayon", [${values}]);\n${table("id: uuid().primaryKey(), rayon: rayonEnum(),")}`;
    expect(changes(rayons('"frais", "boisson"'), rayons('"frais", "épicerie"'))).toEqual([
      {
        kind: "drop_value",
        path: PATH,
        table: "fournisseurs",
        column: "rayon",
        value: "boisson",
      },
    ]);
  });

  it("says nothing of the values of a text, which Postgres does not hold", () => {
    expect(
      changes(
        table('id: uuid().primaryKey(), rayon: text({ enum: ["frais", "boisson"] }),'),
        table('id: uuid().primaryKey(), rayon: text({ enum: ["frais"] }),'),
      ),
    ).toEqual([]);
  });

  it("says the column made required, and the one added required with nothing that fills it", () => {
    expect(
      changes(
        table("id: uuid().primaryKey(), nom: text(),"),
        table(
          'id: uuid().primaryKey(), nom: text().notNull(), ville: text().notNull(), pays: text().notNull().default("France"),',
        ),
      ),
    ).toEqual([
      { kind: "not_null_without_default", path: PATH, table: "fournisseurs", column: "ville" },
      { kind: "set_not_null", path: PATH, table: "fournisseurs", column: "nom" },
    ]);
  });

  it("says the type changed, not another name of the same type", () => {
    expect(
      changes(
        table("id: serial().primaryKey(), note: text(), jours: text(), prix: decimal(),"),
        table(
          "id: integer().primaryKey(), note: integer(), jours: text().array(), prix: numeric(),",
        ),
      ),
    ).toEqual([
      { kind: "type_change", path: PATH, table: "fournisseurs", column: "note" },
      { kind: "type_change", path: PATH, table: "fournisseurs", column: "jours" },
    ]);
  });

  // 3.50 became 4 and « inconnu » « inc », where the tool said the migration might fail (test of
  // 2026-12-16, N2). Each read from what Postgres 18 makes of such a cast.
  describe("what the new type of a column takes from its values (N2)", () => {
    /** The change of a column from a type to another; undefined when nothing is said. */
    const retyped = (before: string, after: string) => {
      const code = (type: string) =>
        `export const rayonEnum = pgEnum("rayon", ["frais", "boisson"]);\n${table(`id: uuid().primaryKey(), prix: ${type},`)}`;
      const said = changes(code(before), code(after));
      expect(said.length).toBeLessThan(2);
      if (said[0]) {
        expect(said[0]).toMatchObject({ kind: "type_change", path: PATH, column: "prix" });
      }
      return said[0] && (said[0].loss ?? "whole");
    };

    it.each([
      // Numbers: rounded to the unit, to fewer decimals, to the digits a float holds.
      ["numeric({ precision: 12, scale: 2 })", "integer()", { to: "integer" }],
      ["doublePrecision()", 'bigint({ mode: "number" })', { to: "integer" }],
      ["numeric({ precision: 12, scale: 2 })", "numeric({ precision: 12 })", { to: "integer" }],
      [
        "numeric({ precision: 12, scale: 2 })",
        "numeric({ precision: 12, scale: 1 })",
        { to: "decimals", size: 1 },
      ],
      ["numeric()", "numeric({ precision: 12, scale: 2 })", { to: "decimals", size: 2 }],
      ["numeric({ precision: 12, scale: 2 })", "real()", { to: "digits", size: 6 }],
      ['bigint({ mode: "number" })', "doublePrecision()", { to: "digits", size: 15 }],
      // Texts: cut, whatever was written as one.
      ["text()", "varchar({ length: 3 })", { to: "length", size: 3 }],
      ["varchar({ length: 20 })", "varchar({ length: 3 })", { to: "length", size: 3 }],
      ["text()", "char()", { to: "length", size: 1 }],
      ["uuid()", "varchar({ length: 8 })", { to: "length", size: 8 }],
      ["rayonEnum()", "varchar({ length: 5 })", { to: "length", size: 5 }],
      ["text().array()", "varchar({ length: 3 }).array()", { to: "length", size: 3 }],
      // Dates.
      ["timestamp({ withTimezone: true })", "date()", { to: "date" }],
      ["timestamp()", "time()", { to: "time" }],
      // A text may be no number and no date at all, besides.
      ["text()", "numeric({ precision: 12, scale: 2 })", { to: "decimals", size: 2, fails: true }],
      ["text()", "date()", { to: "date", fails: true }],
    ])("from %s to %s", (before, after, loss) => {
      expect(retyped(before, after)).toEqual(loss);
    });

    it.each([
      ["integer()", "numeric({ precision: 12, scale: 2 })"],
      ["integer()", "text()"],
      ["integer()", "varchar({ length: 20 })"],
      ["smallint()", "integer()"],
      ["numeric({ precision: 12, scale: 2 })", "doublePrecision()"],
      ["uuid()", "varchar({ length: 36 })"],
      ["rayonEnum()", "varchar({ length: 7 })"],
      ["date()", "timestamp()"],
      // Refused, never changed: « 3.5 » is no integer, and a large number has no room left.
      ["text()", "integer()"],
      ['bigint({ mode: "number" })', "integer()"],
      ["numeric({ precision: 12, scale: 2 })", "numeric({ precision: 8, scale: 2 })"],
      ["text()", "text().array()"],
    ])("from %s to %s, which keeps them whole or fails", (before, after) => {
      expect(retyped(before, after)).toBe("whole");
    });

    it.each([
      ["varchar({ length: 3 })", "varchar({ length: 20 })"],
      ["varchar({ length: 3 })", "varchar()"],
      ["numeric({ precision: 8, scale: 2 })", "numeric({ precision: 12, scale: 2 })"],
      ["numeric({ precision: 8, scale: 2 })", "numeric()"],
    ])("from %s to %s, which only gives them room: nothing to say", (before, after) => {
      expect(retyped(before, after)).toBeUndefined();
    });
  });

  it("says the column two rows may no longer share", () => {
    expect(
      changes(
        table("id: uuid().primaryKey(), code: text(),"),
        table(
          'id: uuid().primaryKey(), code: text().unique(), siret: text().unique(), zone: text().unique().default("nord"),',
        ),
      ),
    ).toEqual([
      { kind: "add_unique", path: PATH, table: "fournisseurs", column: "zone" },
      { kind: "add_unique", path: PATH, table: "fournisseurs", column: "code" },
    ]);
  });

  it("says the rule added or changed, not the one taken out", () => {
    const columns = "id: uuid().primaryKey(), heures: integer(),";
    const rule = (name: string, code: string) =>
      table(columns, { extras: `, (table) => [check("${name}", sql\`${code}\`)]` });
    const min = (least: number) => rule("heures_min", `\${table.heures} >= ${least}`);
    const said = { kind: "add_check", path: PATH, table: "fournisseurs" };
    expect(changes(table(columns), min(0))).toEqual([{ ...said, column: "heures" }]);
    expect(changes(min(0), min(5))).toEqual([{ ...said, column: "heures" }]);
    expect(changes(min(0), table(columns))).toEqual([]);
    expect(changes(table(columns), rule("pair", "mod(${table.heures}, 2) = 0"))).toEqual([said]);
  });

  it("says nothing of a table added, nor of a column that asks nothing of the rows", () => {
    expect(changes("", table("id: uuid().primaryKey(), nom: text().notNull(),"))).toEqual([]);
    expect(
      changes(
        table("id: uuid().primaryKey(), nom: text().notNull(),"),
        table(
          "id: uuid().primaryKey(), nom: text(), note: text(), cree_le: timestamp().notNull().defaultNow(),",
        ),
      ),
    ).toEqual([]);
  });
});
