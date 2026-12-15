import { describe, expect, it } from "vitest";

import type { AdminTablesTablesItem } from "#src/api/generated/api.schemas";
import { readBulkRows, rowsLeft } from "#src/components/database/bulk-rows";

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

  // What a spreadsheet exports in French: Postgres read 05/12/2026 as the 12th of May, and said
  // nothing (gardening test of 2026-12-15, K17).
  describe("the dates and the numbers of a French spreadsheet", () => {
    const sites: AdminTablesTablesItem = {
      ...clients,
      name: "chantiers",
      columns: [
        column("client"),
        column("debut", "date"),
        column("prevu", "timestamp"),
        column("recu", "timestamp with time zone"),
        column("budget", "numeric(10, 2)"),
        column("equipe", "integer"),
      ],
    };
    const only = (name: string, value: string) => {
      const reading = readBulkRows(`client;${name}\nA;"${value}"`, sites);
      if (reading === undefined || "error" in reading) return reading?.error;
      return reading.rows[0]![name];
    };

    it("sends a date written day first as the one it is, and a decimal comma as a point", () => {
      expect(
        readBulkRows(
          "client;debut;budget;equipe\nClos 05/12/2026;05/12/2026;1 200,50;3\nB;2026-12-06;12.5;",
          sites,
        ),
      ).toEqual({
        rows: [
          { client: "Clos 05/12/2026", debut: "2026-12-05", budget: "1200.50", equipe: "3" },
          { client: "B", debut: "2026-12-06", budget: "12.5" },
        ],
        columns: ["client", "debut", "budget", "equipe"],
        format: "csv",
        converted: { count: 2, from: "05/12/2026", to: "2026-12-05" },
      });
      expect(only("debut", "5.12.2026")).toBe("2026-12-05");
      expect(only("debut", "05-12-2026")).toBe("2026-12-05");
      expect(only("debut", "05/12/2026 00:00")).toBe("2026-12-05");
      expect(only("prevu", "05/12/2026 14:30")).toBe("2026-12-05T14:30");
      expect(only("prevu", "05/12/2026 9:05:10")).toBe("2026-12-05T09:05:10");
      expect(only("prevu", "05/12/2026")).toBe("2026-12-05");
    });

    it("reads a moment with no zone at the hour of this browser, as the form of a row does", () => {
      const moment = (value: string) => {
        const sent = only("recu", value) as string;
        expect(sent).toMatch(/T\d{2}:\d{2}[\d:.]*[+-]\d{2}:\d{2}$/);
        return new Date(sent).getTime();
      };
      expect(moment("05/12/2026 14:30")).toBe(new Date(2026, 11, 5, 14, 30).getTime());
      expect(moment("2026-07-05 14:30:15")).toBe(new Date(2026, 6, 5, 14, 30, 15).getTime());
      expect(moment("05/12/2026")).toBe(new Date(2026, 11, 5).getTime());
      // With its zone, it says its moment itself.
      expect(only("recu", "2026-12-05T14:30:00Z")).toBe("2026-12-05T14:30:00Z");
      expect(only("recu", "2026-12-05 14:30:00.123456+01")).toBe("2026-12-05 14:30:00.123456+01");
    });

    it("reads the texts of a list in JSON the same way, its other values as they are", () => {
      expect(
        readBulkRows('[{"debut": "05/12/2026", "budget": 12.5, "equipe": null}]', sites),
      ).toMatchObject({ rows: [{ debut: "2026-12-05", budget: 12.5, equipe: null }] });
    });

    it.each([
      ["a day that is not one", "debut", "31/02/2026"],
      ["a month first", "debut", "12/25/2026"],
      ["a year of two digits", "debut", "05/12/26"],
      ["an ISO date that is not one", "debut", "2026-13-05"],
      ["a date in words", "debut", "5 décembre 2026"],
      ["an hour that is not one", "prevu", "05/12/2026 25:00"],
    ])("refuses %s, with its row and its column", (_, name, value) => {
      expect(only(name, value)).toBe(
        `Ligne 1, colonne ${name} : « ${value} » n'est pas une date. Écrivez 2026-12-05 ou 05/12/2026 (jour, mois, année)${
          name === "prevu" ? ", et l'heure après un espace : 05/12/2026 14:30" : ""
        }.`,
      );
    });

    it("leaves to the project a number it does not read, and what Postgres writes itself", () => {
      expect(only("equipe", "trois")).toBe("trois");
      expect(only("equipe", "2,5")).toBe("2,5");
      expect(only("budget", "1.2E+05")).toBe("1.2E+05");
      expect(only("debut", "infinity")).toBe("infinity");
    });
  });

  it("takes 10,000 rows, and refuses more (K18)", () => {
    const rows = (count: number) =>
      `nom\n${Array.from({ length: count }, (_, index) => `n${index}`).join("\n")}`;
    expect(readBulkRows(rows(10_000), clients)).toMatchObject({ format: "csv" });
    const refused = readBulkRows(rows(10_001), clients);
    expect(refused).toEqual({
      error: expect.stringMatching(/^10\s000 lignes au plus à la fois : 10\s001 sont collées\.$/),
    });
  });

  it.each([
    ["a spreadsheet", 'nom\ttaux\nAnne\t31\n"Léa ""L"""\t\n"deux\tmots\nici"\t7\n'],
    ["a CSV", 'nom,taux\nAnne,31\n"Léa ""L""",\n"deux,mots\nici",7\n'],
    ["a JSON", JSON.stringify([{ nom: "Anne", taux: 31 }, { nom: 'Léa "L"' }, { taux: null }])],
  ])("gives the rows of %s that are left, to be read the same (K18)", (_, text) => {
    const read = (pasted: string) => {
      const reading = readBulkRows(pasted, clients);
      if (!reading || "error" in reading) throw new Error(reading?.error ?? "Nothing read");
      return reading;
    };
    expect(read(text).rows).toHaveLength(3);
    expect(read(rowsLeft(text, 1))).toEqual({ ...read(text), rows: read(text).rows.slice(1) });
  });

  it("gives the rows left as they were pasted, not as they are sent (K18)", () => {
    expect(rowsLeft("debut;budget\n05/12/2026;1200,50\n\n06/12/2026;3,5\n", 1)).toBe(
      "debut;budget\n06/12/2026;3,5\n",
    );
  });
});
