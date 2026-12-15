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

// The constraints of a column written from its popover (gardening test of 2026-12-13, J23): the
// rows already there may break them, and the migration then fails on that table.
describe("the warnings of a migration: a constraint added (J23)", () => {
  it("find a check or a unique constraint added to a table already there", () => {
    expect(
      migrationWarnings(
        PATH,
        migration(
          'ALTER TABLE "heures" ADD CONSTRAINT "heures_min" CHECK ("heures"."heures" >= 0);',
          'ALTER TABLE "heures" ADD CONSTRAINT "heures_code_unique" UNIQUE("code");',
          'ALTER TABLE "heures" ADD CONSTRAINT "heures_jour_unique" UNIQUE NULLS NOT DISTINCT("jour");',
        ),
      ),
    ).toEqual([
      { kind: "add_check", path: PATH, table: "heures", constraint: "heures_min" },
      {
        kind: "add_unique",
        path: PATH,
        table: "heures",
        column: "code",
        constraint: "heures_code_unique",
      },
      {
        kind: "add_unique",
        path: PATH,
        table: "heures",
        column: "jour",
        constraint: "heures_jour_unique",
      },
    ]);
  });

  it("let pass a table made with its checks, and a column added empty made unique", () => {
    expect(
      migrationWarnings(
        PATH,
        migration(
          'CREATE TABLE "heures" (\n\t"id" uuid PRIMARY KEY,\n\t"heures" numeric NOT NULL,\n\tCONSTRAINT "heures_min" CHECK ("heures"."heures" >= 0)\n);',
          'ALTER TABLE "chantiers" ADD COLUMN "reference" text;',
          'ALTER TABLE "chantiers" ADD CONSTRAINT "chantiers_reference_unique" UNIQUE("reference");',
        ),
      ),
    ).toEqual([]);
    // With a default, each row gets the same value: two rows are enough to break it.
    expect(
      migrationWarnings(
        PATH,
        migration(
          'ALTER TABLE "chantiers" ADD COLUMN "etat" text DEFAULT \'ouvert\';',
          'ALTER TABLE "chantiers" ADD CONSTRAINT "chantiers_etat_unique" UNIQUE("etat");',
        ),
      ),
    ).toEqual([
      {
        kind: "add_unique",
        path: PATH,
        table: "chantiers",
        column: "etat",
        constraint: "chantiers_etat_unique",
      },
    ]);
    // Nulls that are not distinct: two rows of it are two the same.
    expect(
      migrationWarnings(
        PATH,
        migration(
          'ALTER TABLE "chantiers" ADD COLUMN "code" text;',
          'ALTER TABLE "chantiers" ADD CONSTRAINT "chantiers_code_unique" UNIQUE NULLS NOT DISTINCT("code");',
        ),
      ),
    ).toEqual([
      {
        kind: "add_unique",
        path: PATH,
        table: "chantiers",
        column: "code",
        constraint: "chantiers_code_unique",
      },
    ]);
  });

  it("are said in the output of the commit step, the check by its name", () => {
    const warnings = migrationWarnings(
      PATH,
      migration(
        'ALTER TABLE "heures" ADD CONSTRAINT "heures_min" CHECK ("heures"."heures" >= 0);',
        'ALTER TABLE "heures" ADD CONSTRAINT "heures_code_unique" UNIQUE("code");',
      ),
    );
    expect(warningLines(warnings)).toBe(
      "Check before it is deployed:\n" +
        '  heures: check "heures_min" added, which fails when a row of "heures" breaks it\n' +
        '  heures.code: made unique, which fails when two rows of "heures" share a value\n',
    );
  });
});
