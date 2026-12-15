// The columns of a table as its form view changes them (gardening test of 2026-12-14, J3): one
// added as « Nouvelle table » writes it, before the date of the table, its imports with it; made
// optional or required; taken off, with the imports nothing else reads. The key stays to the code.
import { describe, expect, it } from "vitest";

import type { TableReference } from "./create-elements";
import { applyChanges, type Edit, editWorkflow } from "./edit";
import { readFile } from "./read-file";
import type { IndexedTable } from "./types";

const PATH = "packages/db/src/tables/chantiers.table.ts";

// As « Nouvelle table » writes it.
const chantiers = `import { sql } from "drizzle-orm";
import { snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
  adresse: text(),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`;

const clients: TableReference = {
  name: "clients",
  declaredAs: "clientsTable",
  path: "packages/db/src/tables/clients.table.ts",
  key: "uuid",
};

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

/** Where the definition of a column starts, as the index gives it. */
function at(text: string, name: string) {
  const [table] = readFile(PATH, text).elements as IndexedTable[];
  const column = table?.columns.find((each) => each.name === name);
  if (!column) throw new Error(`No column ${name}`);
  return column.at.from;
}

describe("a column added", () => {
  it("goes before the date of the table, the functions it calls imported in their order", () => {
    expect(
      edited(chantiers, {
        kind: "column-add",
        table: 0,
        column: { name: "montant", type: "decimal" },
      }),
    ).toBe(`import { sql } from "drizzle-orm";
import { numeric, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
  adresse: text(),
  montant: numeric({ precision: 12, scale: 2 }).notNull(),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`);
  });

  it("writes a list of choices after the imports, and a relation with the import of its table", () => {
    const withList = edited(chantiers, {
      kind: "column-add",
      table: 0,
      column: { name: "statut", type: "enum", values: ["prévu", "fait"], default: "prévu" },
    });
    const both = edited(withList, {
      kind: "column-add",
      table: 0,
      column: { name: "client_id", type: "relation", optional: true, references: clients },
    });
    expect(both).toBe(`import { sql } from "drizzle-orm";
import { pgEnum, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { clientsTable } from "./clients.table";

export const chantiersStatutEnum = pgEnum("chantiers_statut", ["prévu", "fait"]);

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
  adresse: text(),
  statut: chantiersStatutEnum().notNull().default("prévu"),
  client_id: uuid().references(() => clientsTable.id),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`);
    // The index reads them back: the list, the relation.
    const [table] = readFile(PATH, both).elements as IndexedTable[];
    expect(table?.columns.find((column) => column.name === "statut")?.values).toEqual([
      "prévu",
      "fait",
    ]);
    expect(table?.columns.find((column) => column.name === "client_id")?.references).toEqual({
      table: "clientsTable",
      column: "id",
    });
  });

  it("goes last in a table with no date, on its line when it is written on one", () => {
    const oneLine = `import { integer, snakeCase, text } from "drizzle-orm/pg-core";

export const tagsTable = snakeCase.table("tags", { id: integer().primaryKey(), nom: text() });
`;
    expect(
      edited(oneLine, {
        kind: "column-add",
        table: 0,
        column: { name: "actif", type: "boolean", default: true },
      }),
    ).toContain(
      'snakeCase.table("tags", { id: integer().primaryKey(), nom: text(), actif: boolean().notNull().default(true) });',
    );
    const noComma = `import { integer, snakeCase } from "drizzle-orm/pg-core";

export const tagsTable = snakeCase.table("tags", {
  id: integer().primaryKey()
});
`;
    expect(
      edited(noComma, { kind: "column-add", table: 0, column: { name: "nom", type: "string" } }),
    ).toContain(`{
  id: integer().primaryKey(),
  nom: text().notNull(),
});`);
  });

  it("says what stops it, and writes nothing", () => {
    const add = (column: Extract<Edit, { kind: "column-add" }>["column"], table = 0) =>
      refusal(chantiers, { kind: "column-add", table, column });
    expect(add({ name: "nom", type: "string" })).toBe("La table a déjà sa colonne nom.");
    expect(add({ name: "Nom", type: "string" })).toBe(
      "Le nom de la colonne Nom s'écrit en minuscules, chiffres et _, sans chiffre au début.",
    );
    expect(add({ name: "statut", type: "enum", values: [] })).toBe(
      "La liste de choix statut n'a aucune valeur.",
    );
    expect(add({ name: "client_id", type: "relation" })).toBe(
      "La relation client_id ne dit pas vers quelle table.",
    );
    expect(add({ name: "nom2", type: "string" }, 1)).toBe(
      "Cette table n'est plus dans le fichier : relisez-le.",
    );
    const declared = `${chantiers}\nexport const chantiersStatutEnum = 1;\n`;
    expect(
      refusal(declared, {
        kind: "column-add",
        table: 0,
        column: { name: "statut", type: "enum", values: ["a"] },
      }),
    ).toBe("Le fichier déclare déjà chantiersStatutEnum.");
  });

  it("numbers the tables of a file as the index does, one not written as a literal too", () => {
    const two = chantiers.replace(
      "export const chantiersTable",
      "export const archivesTable = snakeCase.table(ARCHIVES, archiveColumns);\n\nexport const chantiersTable",
    );
    const tables = readFile(PATH, two).elements as IndexedTable[];
    expect(tables.map((table) => table.declaredAs)).toEqual(["archivesTable", "chantiersTable"]);
    expect(
      refusal(two, { kind: "column-add", table: 0, column: { name: "note", type: "string" } }),
    ).toBe(
      "Cette table ne s'écrit pas comme le formulaire l'écrit : ajoutez la colonne dans la vue Code.",
    );
    expect(
      edited(two, { kind: "column-add", table: 1, column: { name: "note", type: "string" } }),
    ).toContain("  note: text().notNull(),\n  created_at");
  });
});

describe("a column made optional or required", () => {
  it("loses its .notNull(), on its line or on another, or gets one at the end of its chain", () => {
    const optional = edited(chantiers, {
      kind: "column-optional",
      at: at(chantiers, "nom"),
      optional: true,
    });
    expect(optional).toContain("  nom: text(),\n");
    const required = edited(optional, {
      kind: "column-optional",
      at: at(optional, "adresse"),
      optional: false,
    });
    expect(required).toContain("  adresse: text().notNull(),\n");

    const lines = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const sitesTable = snakeCase.table("sites", {
  id: uuid().primaryKey(),
  nom: text()
    .notNull()
    .default("x"),
});
`;
    expect(
      edited(lines, { kind: "column-optional", at: at(lines, "nom"), optional: true }),
    ).toContain(
      `  nom: text()
    .default("x"),`,
    );
    // Already as asked: nothing to write.
    expect(
      editWorkflow(PATH, chantiers, {
        kind: "column-optional",
        at: at(chantiers, "nom"),
        optional: false,
      }),
    ).toEqual({ changes: [] });
  });

  it("leaves the key to the code", () => {
    expect(
      refusal(chantiers, { kind: "column-optional", at: at(chantiers, "id"), optional: true }),
    ).toBe("La clé de la table se change dans la vue Code.");
    expect(refusal(chantiers, { kind: "column-remove", at: at(chantiers, "id") })).toBe(
      "La clé de la table se change dans la vue Code.",
    );
    expect(refusal(chantiers, { kind: "column-optional", at: 1, optional: true })).toBe(
      "Cette colonne n'est plus où l'index la lisait : relisez le fichier.",
    );
  });
});

// Read only in the form: « Par défaut » was changed in the code (gardening test of 2026-12-15, K9).
describe("the default of a column", () => {
  const table = `import { boolean, date, integer, numeric, pgEnum, snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const statutEnum = pgEnum("statut", ["prévu", "fait"]);

export const reservationsTable = snakeCase.table("reservations", {
  id: uuid().primaryKey(),
  note: text(),
  quantite: integer()
    .default(2)
    .notNull(),
  montant: numeric().notNull(),
  prix: numeric({ mode: "number" }).default(1.5),
  statut: statutEnum().notNull().default("prévu"),
  actif: boolean().notNull(),
  jour: date().defaultNow(),
  code: text().$defaultFn(() => "x"),
  rang: integer().default(sql\`1 + 1\`),
  chantier_id: uuid().references(() => chantiersTable.id),
});
`;
  const columnDefault = (column: string, value?: string | boolean) =>
    ({
      kind: "column-default",
      table: 0,
      column,
      ...(value === undefined ? {} : { default: value }),
    }) as const;
  const lineOf = (text: string, name: string) =>
    text.split("\n").find((line) => line.startsWith(`  ${name}:`));

  it("is written at the end of its chain, replaced where it is, or taken off (K9)", () => {
    expect(lineOf(edited(table, columnDefault("note", "à voir")), "note")).toBe(
      '  note: text().default("à voir"),',
    );
    expect(lineOf(edited(table, columnDefault("montant", "12,5")), "montant")).toBe(
      '  montant: numeric().notNull().default("12.5"),',
    );
    expect(lineOf(edited(table, columnDefault("prix", "2,5")), "prix")).toBe(
      '  prix: numeric({ mode: "number" }).default(2.5),',
    );
    expect(lineOf(edited(table, columnDefault("statut", "fait")), "statut")).toBe(
      '  statut: statutEnum().notNull().default("fait"),',
    );
    expect(lineOf(edited(table, columnDefault("actif", false)), "actif")).toBe(
      "  actif: boolean().notNull().default(false),",
    );
    expect(lineOf(edited(table, columnDefault("jour")), "jour")).toBe("  jour: date(),");
    expect(edited(table, columnDefault("quantite", "3"))).toContain(
      "  quantite: integer()\n    .default(3)\n    .notNull(),",
    );
    expect(edited(table, columnDefault("quantite"))).toContain(
      "  quantite: integer()\n    .notNull(),",
    );
    // Already as asked: nothing to write.
    expect(editWorkflow(PATH, table, columnDefault("note"))).toEqual({ changes: [] });
  });

  it("is refused when the column would not hold it, and left to the code when it is code (K9)", () => {
    expect(refusal(table, columnDefault("quantite", "beaucoup"))).toBe(
      "La valeur par défaut de quantite, beaucoup, n'est pas un nombre entier.",
    );
    expect(refusal(table, columnDefault("statut", "perdu"))).toBe(
      "La valeur par défaut de statut, perdu, n'est pas une de ses valeurs.",
    );
    for (const name of ["id", "code", "rang", "chantier_id"]) {
      expect(refusal(table, columnDefault(name, "1"))).toBe(
        `La valeur par défaut de ${name} se change dans la vue Code.`,
      );
    }
    expect(refusal(table, columnDefault("absente", "1"))).toBe(
      "La colonne absente n'est plus dans cette table : relisez le fichier.",
    );
  });
});

describe("a column taken off", () => {
  it("goes with its line, and the imports nothing else reads", () => {
    const withAmount = edited(chantiers, {
      kind: "column-add",
      table: 0,
      column: { name: "montant", type: "decimal" },
    });
    expect(edited(withAmount, { kind: "column-remove", at: at(withAmount, "montant") })).toBe(
      chantiers,
    );
    // `text` is still read by `nom`.
    expect(edited(chantiers, { kind: "column-remove", at: at(chantiers, "adresse") })).toBe(
      chantiers.replace("  adresse: text(),\n", ""),
    );
  });

  it("goes from a table written on one line, the last one with the comma before it", () => {
    const oneLine = `import { integer, snakeCase, text } from "drizzle-orm/pg-core";

export const tagsTable = snakeCase.table("tags", { id: integer().primaryKey(), nom: text(), code: text() });
`;
    expect(edited(oneLine, { kind: "column-remove", at: at(oneLine, "nom") })).toContain(
      "{ id: integer().primaryKey(), code: text() }",
    );
    expect(edited(oneLine, { kind: "column-remove", at: at(oneLine, "code") })).toContain(
      "{ id: integer().primaryKey(), nom: text() }",
    );
  });

  it("leaves a list of the file, which other files may read", () => {
    const withList = edited(chantiers, {
      kind: "column-add",
      table: 0,
      column: { name: "statut", type: "enum", values: ["prévu"] },
    });
    const without = edited(withList, { kind: "column-remove", at: at(withList, "statut") });
    expect(without).toContain(
      'export const chantiersStatutEnum = pgEnum("chantiers_statut", ["prévu"]);',
    );
    expect(without).toContain("import { pgEnum, snakeCase, text, timestamp, uuid }");
  });
});
