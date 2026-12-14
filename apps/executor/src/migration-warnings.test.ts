import { describe, expect, it } from "vitest";

import { migrationWarnings, warningLines } from "#src/migration-warnings";

const PATH = "packages/db/migrations/20261214120000_reference/migration.sql";
/** Statements as drizzle-kit 1.0 RC's `generate` writes them, a breakpoint between two. */
const migration = (...statements: string[]) => statements.join("\n--> statement-breakpoint\n");

describe("the warnings of a migration (test of 2026-12-14, J33)", () => {
  it("find a column added NOT NULL with nothing to fill the rows there", () => {
    expect(
      migrationWarnings(
        PATH,
        migration('ALTER TABLE "chantiers" ADD COLUMN "reference" text NOT NULL;'),
      ),
    ).toEqual([
      { kind: "not_null_without_default", path: PATH, table: "chantiers", column: "reference" },
    ]);
    // A primary key needs a value on each row too.
    expect(
      migrationWarnings(PATH, migration('ALTER TABLE "lots" ADD COLUMN "code" text PRIMARY KEY;')),
    ).toEqual([{ kind: "not_null_without_default", path: PATH, table: "lots", column: "code" }]);
  });

  it("let a column added pass when its rows get a value or need none", () => {
    expect(
      migrationWarnings(
        PATH,
        migration(
          'ALTER TABLE "chantiers" ADD COLUMN "note" text;',
          'ALTER TABLE "chantiers" ADD COLUMN "etat" text DEFAULT \'ouvert\' NOT NULL;',
          'ALTER TABLE "chantiers" ADD COLUMN "cree_le" timestamp DEFAULT now() NOT NULL;',
          'ALTER TABLE "chantiers" ADD COLUMN "numero" integer GENERATED ALWAYS AS IDENTITY (sequence name "chantiers_numero_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1);',
          'ALTER TABLE "chantiers" ADD COLUMN "rang" serial;',
          'ALTER TABLE "chantiers" ADD COLUMN "total" integer GENERATED ALWAYS AS (1) STORED NOT NULL;',
        ),
      ),
    ).toEqual([]);
  });

  it("find NOT NULL set, a type changed, a column or a table dropped", () => {
    expect(
      migrationWarnings(
        PATH,
        migration(
          'ALTER TABLE "chantiers" ALTER COLUMN "client" SET NOT NULL;',
          'ALTER TABLE "chantiers" ALTER COLUMN "surface" SET DATA TYPE integer USING "surface"::integer;',
          'ALTER TABLE "taches" DROP COLUMN "ancienne";',
          'DROP TABLE "brouillons";',
        ),
      ),
    ).toEqual([
      { kind: "set_not_null", path: PATH, table: "chantiers", column: "client" },
      { kind: "type_change", path: PATH, table: "chantiers", column: "surface" },
      { kind: "drop_column", path: PATH, table: "taches", column: "ancienne" },
      { kind: "drop_table", path: PATH, table: "brouillons" },
    ]);
  });

  it("name the table without its schema, and the same change once", () => {
    // An enum made again: the column goes to text, then back to the enum.
    expect(
      migrationWarnings(
        PATH,
        migration(
          'ALTER TABLE "wf"."runs" ALTER COLUMN "status" SET DATA TYPE text;',
          'DROP TYPE "wf"."status";',
          "CREATE TYPE \"wf\".\"status\" AS ENUM('running', 'done');",
          'ALTER TABLE "wf"."runs" ALTER COLUMN "status" SET DATA TYPE "wf"."status" USING "status"::"wf"."status";',
        ),
      ),
    ).toEqual([{ kind: "type_change", path: PATH, table: "runs", column: "status" }]);
  });

  it("say nothing of the rest: tables made, columns made nullable, defaults, indexes, comments", () => {
    expect(
      migrationWarnings(
        PATH,
        [
          '-- DROP TABLE "oublie";',
          migration(
            'CREATE TABLE "chantiers" (\n\t"id" uuid PRIMARY KEY,\n\t"nom" text NOT NULL\n);',
            'ALTER TABLE "chantiers" ALTER COLUMN "nom" DROP NOT NULL;',
            'ALTER TABLE "chantiers" ALTER COLUMN "nom" SET DEFAULT \'sans nom\';',
            'CREATE INDEX "chantiers_nom_index" ON "chantiers" ("nom");',
            'ALTER TABLE "chantiers" RENAME COLUMN "nom" TO "titre";',
          ),
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("are said in the output of the commit step, one line each", () => {
    const warnings = migrationWarnings(
      PATH,
      migration(
        'ALTER TABLE "chantiers" ADD COLUMN "reference" text NOT NULL;',
        'DROP TABLE "brouillons";',
      ),
    );
    expect(warningLines(warnings)).toBe(
      "Check before it is deployed:\n" +
        '  chantiers.reference: NOT NULL without a default, which fails when "chantiers" has rows\n' +
        "  brouillons: dropped, with its rows\n",
    );
    expect(warningLines([])).toBe("");
  });
});
