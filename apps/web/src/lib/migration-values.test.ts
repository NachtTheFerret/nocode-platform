import { describe, expect, it } from "vitest";

import { sqlText, withValueForRows } from "#src/lib/migration-values";

/** A migration as drizzle-kit 1.0 RC writes it, a breakpoint between two statements. */
const migration = (...statements: string[]) => statements.join("\n--> statement-breakpoint\n");

describe("a value for the rows already there (test of 2026-12-14, J33)", () => {
  it("is the column's default in its statement, dropped right after", () => {
    const before = migration(
      'CREATE TABLE "lots" (\n\t"id" uuid PRIMARY KEY\n);',
      'ALTER TABLE "chantiers" ADD COLUMN "reference" text NOT NULL;',
      'ALTER TABLE "chantiers" ADD COLUMN "note" text;',
    );
    expect(withValueForRows(before, "chantiers", "reference", "C-0001")).toBe(
      migration(
        'CREATE TABLE "lots" (\n\t"id" uuid PRIMARY KEY\n);',
        'ALTER TABLE "chantiers" ADD COLUMN "reference" text DEFAULT \'C-0001\' NOT NULL;',
        'ALTER TABLE "chantiers" ALTER COLUMN "reference" DROP DEFAULT;',
        'ALTER TABLE "chantiers" ADD COLUMN "note" text;',
      ),
    );
  });

  it("keeps the table's schema, and what follows NOT NULL", () => {
    expect(
      withValueForRows(
        'ALTER TABLE "wf"."runs" ADD COLUMN "rang" integer NOT NULL UNIQUE;\n',
        "runs",
        "rang",
        "0",
      ),
    ).toBe(
      'ALTER TABLE "wf"."runs" ADD COLUMN "rang" integer DEFAULT \'0\' NOT NULL UNIQUE;\n' +
        "--> statement-breakpoint\n" +
        'ALTER TABLE "wf"."runs" ALTER COLUMN "rang" DROP DEFAULT;\n',
    );
  });

  it("doubles the quotes of the value, which stays a text of SQL", () => {
    expect(sqlText("l'atelier")).toBe("'l''atelier'");
    expect(sqlText("'); DROP TABLE chantiers; --")).toBe("'''); DROP TABLE chantiers; --'");
    expect(
      withValueForRows(
        'ALTER TABLE "chantiers" ADD COLUMN "lieu" text NOT NULL;',
        "chantiers",
        "lieu",
        "l'atelier",
      ),
    ).toContain("DEFAULT 'l''atelier' NOT NULL;");
  });

  it("finds nothing to change in a statement given a default, another column, or none", () => {
    const given = 'ALTER TABLE "chantiers" ADD COLUMN "etat" text DEFAULT \'ouvert\' NOT NULL;';
    expect(withValueForRows(given, "chantiers", "etat", "fermé")).toBeUndefined();
    const other = 'ALTER TABLE "chantiers" ADD COLUMN "reference" text NOT NULL;';
    expect(withValueForRows(other, "chantiers", "numero", "1")).toBeUndefined();
    expect(withValueForRows(other, "taches", "reference", "1")).toBeUndefined();
    // A name that a pattern would read otherwise is matched as it is.
    expect(withValueForRows(other, "chantier.", "reference", "1")).toBeUndefined();
  });
});
