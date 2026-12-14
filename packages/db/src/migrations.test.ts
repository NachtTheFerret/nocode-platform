import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * What a migration may do to the rows a database already has (AGENTS.md, schema change): drop
 * what holds them, change their type, or require a value they do not have. Each statement that
 * does, in words; nothing for one that only adds.
 */
function risksOf(sql: string) {
  const risks: string[] = [];
  const statements = sql
    .replace(/--.*$/gm, "")
    .split(/;|--> statement-breakpoint/)
    .map((statement) => statement.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  for (const statement of statements) {
    // Dropping a default or a NOT NULL loosens a column: no row is lost or refused.
    const drop = /\bDROP (?!DEFAULT\b|NOT NULL\b|IDENTITY\b|EXPRESSION\b)(\w+)/i.exec(statement);
    if (drop) {
      risks.push(`drops a ${drop[1]!.toLowerCase()}: ${statement}`);
    }
    if (/\bALTER COLUMN "?[\w ]+"? (SET DATA )?TYPE\b/i.test(statement)) {
      risks.push(`changes a type: ${statement}`);
    }
    if (/\bSET NOT NULL\b/i.test(statement)) {
      risks.push(`makes a column NOT NULL: ${statement}`);
    }
    if (/\bADD COLUMN\b/i.test(statement) && /\bNOT NULL\b/i.test(statement)) {
      if (!/\bDEFAULT\b/i.test(statement)) {
        risks.push(`adds a NOT NULL column without a default: ${statement}`);
      }
    }
  }
  return risks;
}

/**
 * The migrations that do, read and kept: why the rows they touch are safe. A new one fails the
 * test until it is listed here, which puts it, and its reason, in the pull request.
 */
const REVIEWED = new Map([
  [
    "20261109225102_remove_shop",
    "drops orders and products, the demo tables of the template, before the platform held data",
  ],
  [
    "20261111220449_applications-done",
    "drops environments.url and admin_key once 20261111220350_applications-from-environments " +
      "copied them to deployments, and sets the slugs it filled NOT NULL (ADR 0017)",
  ],
  [
    "20261208015110_overrated_glorian",
    "drops flux_layouts, where the boxes of the canvas of the Flux were moved: the Flux in " +
      "chains has no boxes to place (lot 5 of the big test), so its rows are lost on purpose",
  ],
  [
    "20261214174251_outgoing_arachne",
    "drops deployments.admin_key and key_set_at: an environment holds one key since " +
      "20261214112943_unique_energizer (ADR 0022); a key not yet moved to its environment is " +
      "lost on purpose (the owner's choice, 14 December 2026), and is given again",
  ],
]);

const migrations = join(import.meta.dirname, "..", "migrations");
const folders = readdirSync(migrations, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

describe("risksOf", () => {
  it("finds a drop, a type change and a NOT NULL that existing rows may not meet", () => {
    expect(risksOf('DROP TABLE "orders";')).toHaveLength(1);
    expect(risksOf('ALTER TABLE "a" DROP COLUMN "url";')).toHaveLength(1);
    expect(risksOf('ALTER TABLE "a" DROP CONSTRAINT "a_b_fkey";')).toHaveLength(1);
    expect(risksOf('ALTER TABLE "a" ALTER COLUMN "n" SET DATA TYPE bigint;')).toHaveLength(1);
    expect(risksOf('ALTER TABLE "a" ALTER COLUMN "n" TYPE bigint USING n::bigint;')).toHaveLength(
      1,
    );
    expect(risksOf('ALTER TABLE "a" ALTER COLUMN "slug" SET NOT NULL;')).toHaveLength(1);
    expect(risksOf('ALTER TABLE "a" ADD COLUMN "b" text NOT NULL;')).toHaveLength(1);
  });

  it("leaves what only adds or loosens, and what a comment says", () => {
    expect(
      risksOf(
        [
          '-- drops columns; it cannot move rows.\nCREATE TABLE "a" ("id" uuid NOT NULL);',
          'ALTER TABLE "a" ADD COLUMN "c" boolean DEFAULT false NOT NULL;',
          'ALTER TABLE "a" ADD COLUMN "d" text;',
          'ALTER TABLE "a" ALTER COLUMN "d" DROP DEFAULT;',
          'ALTER TABLE "a" ALTER COLUMN "d" DROP NOT NULL;',
          'ALTER TABLE "a" ADD CONSTRAINT "a_fkey" FOREIGN KEY ("p") REFERENCES "p"("id") ON DELETE CASCADE;',
        ].join("--> statement-breakpoint\n"),
      ),
    ).toEqual([]);
  });
});

describe("the migrations", () => {
  it("are all read", () => {
    expect(folders.length).toBeGreaterThan(0);
  });

  it.each(folders)("%s drops, retypes or requires nothing, or is reviewed", (folder) => {
    const risks = risksOf(readFileSync(join(migrations, folder, "migration.sql"), "utf8"));
    if (REVIEWED.has(folder)) {
      // A reviewed migration that no longer does any of it is listed for nothing.
      expect(risks, `${folder} is listed in REVIEWED but does none of it`).not.toEqual([]);
    } else {
      expect(
        risks,
        `${folder}: say in the pull request how the existing rows are kept, then list it in REVIEWED`,
      ).toEqual([]);
    }
  });

  it("lists in REVIEWED only migrations that exist", () => {
    expect([...REVIEWED.keys()].filter((folder) => !folders.includes(folder))).toEqual([]);
  });
});
