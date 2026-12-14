import { describe, expect, it } from "vitest";

import type { AdminTablesTablesItem } from "#src/api/generated/api.schemas";
import { readBulkRows } from "#src/components/database/bulk-rows";

const column = (name: string, type = "text") => ({
  name,
  type,
  notNull: false,
  hasDefault: false,
  primaryKey: false,
});

const clients: AdminTablesTablesItem = {
  name: "clients",
  columns: [column("id", "uuid"), column("nom"), column("ville"), column("taux", "integer")],
  primaryKey: ["id"],
  foreignKeys: [],
};

describe("rows pasted to be added together", () => {
  it("reads cells copied from a spreadsheet, their names on the first line, in the order of the table", () => {
    expect(readBulkRows("taux\tnom\n12\tDupont\n\tMartin\n", clients)).toEqual({
      rows: [{ taux: "12", nom: "Dupont" }, { nom: "Martin" }],
      columns: ["nom", "taux"],
      format: "csv",
    });
  });

  it("reads a CSV by its delimiter, its quotes kept whole, and its blank lines left out", () => {
    expect(readBulkRows('nom;ville\n"Dupont; fils";Lyon\n\n"Le ""Clos""";\n', clients)).toEqual({
      rows: [{ nom: "Dupont; fils", ville: "Lyon" }, { nom: 'Le "Clos"' }],
      columns: ["nom", "ville"],
      format: "csv",
    });
  });

  it("reads a list in JSON, or one object alone, its values as they are", () => {
    expect(readBulkRows('[{"nom": "Dupont", "taux": 12}, {"ville": null}]', clients)).toEqual({
      rows: [{ nom: "Dupont", taux: 12 }, { ville: null }],
      columns: ["nom", "ville", "taux"],
      format: "json",
    });
    expect(readBulkRows('{"nom": "Dupont"}', clients)).toMatchObject({ rows: [{ nom: "Dupont" }] });
  });

  it("is nothing while nothing is pasted", () => {
    expect(readBulkRows("  \n ", clients)).toBeUndefined();
  });

  it.each([
    [
      "a column the table does not have",
      "nom,pays\nDupont,France",
      "Colonne inconnue de clients : pays.",
    ],
    [
      "columns the table does not have",
      '[{"a": 1, "b": 2}]',
      "Colonnes inconnues de clients : a, b.",
    ],
    ["a column twice", "nom,nom\nA,B", "La colonne nom revient deux fois."],
    [
      "a column with no name",
      "nom,,ville\nA,B,C",
      "La colonne 2 de la première ligne n'a pas de nom.",
    ],
    [
      "more values than columns",
      "nom\nA\nB,C",
      "La ligne 2 a plus de valeurs (2) que de colonnes (1).",
    ],
    [
      "the names of the columns alone",
      "nom,ville\n",
      "Aucune ligne sous celle des noms des colonnes.",
    ],
    ["an empty list", "[]", "La liste est vide."],
    [
      "an element that is no object",
      '[{"nom": "A"}, "B"]',
      "L'élément 2 n'est pas un objet : chaque ligne s'écrit { \"colonne\": valeur }.",
    ],
  ])("refuses %s, saying what to change", (_, text, error) => {
    expect(readBulkRows(text, clients)).toEqual({ error });
  });

  it("refuses a JSON that does not read, saying where", () => {
    expect(readBulkRows('[{"nom": }]', clients)).toEqual({
      error: expect.stringMatching(/^Ce JSON ne se lit pas : /),
    });
  });

  it("takes 100 rows at once, and refuses more", () => {
    const rows = (count: number) =>
      `nom\n${Array.from({ length: count }, (_, index) => `n${index}`).join("\n")}`;
    expect(readBulkRows(rows(100), clients)).toMatchObject({ format: "csv" });
    expect(readBulkRows(rows(101), clients)).toEqual({
      error: "100 lignes au plus à la fois : 101 sont collées.",
    });
  });
});
