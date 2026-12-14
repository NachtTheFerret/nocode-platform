import { describe, expect, it } from "vitest";

import type { AdminTablesTablesItem } from "#src/api/generated/api.schemas";
import { labelColumnOf, labelOf, relationOf } from "#src/components/database/relations";

const column = (
  name: string,
  type: string,
  more: { primaryKey?: boolean; values?: string[] } = {},
) => ({
  name,
  type,
  notNull: false,
  hasDefault: false,
  primaryKey: more.primaryKey ?? false,
  ...(more.values && { values: more.values }),
});

const clients: AdminTablesTablesItem = {
  name: "clients",
  columns: [
    column("code", "text", { primaryKey: true }),
    column("ville_id", "text"),
    column("statut", "text", { values: ["actif", "parti"] }),
    column("fiche", "jsonb"),
    column("nom", "character varying(80)"),
    column("note", "text"),
  ],
  primaryKey: ["code"],
  foreignKeys: [{ columns: ["ville_id"], table: "villes", foreignColumns: ["id"] }],
};

const villes: AdminTablesTablesItem = {
  name: "villes",
  columns: [column("id", "integer", { primaryKey: true }), column("habitants", "integer")],
  primaryKey: ["id"],
  foreignKeys: [],
};

const chantiers: AdminTablesTablesItem = {
  name: "chantiers",
  columns: [
    column("id", "uuid", { primaryKey: true }),
    column("client_code", "text"),
    column("ville_id", "integer"),
    column("lot", "integer"),
    column("zone", "integer"),
  ],
  primaryKey: ["id"],
  foreignKeys: [
    { columns: ["client_code"], table: "clients", foreignColumns: ["code"], onDelete: "cascade" },
    { columns: ["ville_id"], table: "ailleurs", foreignColumns: ["id"] },
    { columns: ["lot", "zone"], table: "villes", foreignColumns: ["id", "habitants"] },
  ],
};

describe("the column that names a row", () => {
  it("is its first column of text that is not a key, a pointer or a list of values", () => {
    expect(labelColumnOf(clients)).toBe("nom");
  });

  it("is none where no column of text is left: its key names it", () => {
    expect(labelColumnOf(villes)).toBeUndefined();
  });

  it("is said only by a text that holds a letter or a figure", () => {
    expect(labelOf({ nom: "Dupont" }, "nom")).toBe("Dupont");
    expect(labelOf({ nom: "  " }, "nom")).toBeUndefined();
    expect(labelOf({ nom: null }, "nom")).toBeUndefined();
    expect(labelOf({ nom: "Dupont" }, undefined)).toBeUndefined();
  });
});

describe("where a column points", () => {
  it("is the table of its foreign key, the column there and what deleting it does", () => {
    expect(relationOf([clients, villes, chantiers], chantiers, "client_code")).toEqual({
      table: clients,
      column: "code",
      onDelete: "cascade",
    });
  });

  it("is nowhere for a column of no key, of a key of several columns, or of a table unknown", () => {
    const tables = [clients, villes, chantiers];
    expect(relationOf(tables, chantiers, "id")).toBeUndefined();
    expect(relationOf(tables, chantiers, "lot")).toBeUndefined();
    expect(relationOf(tables, chantiers, "ville_id")).toBeUndefined();
  });
});
