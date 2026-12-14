/**
 * What a migration drizzle-kit wrote may do to the rows already there: statements that fail on a
 * table that has rows, or that lose data. drizzle-kit warns of them when it pushes to a database
 * only; `generate`, which the tool runs after each commit that changes the tables, says nothing,
 * and the deploy of Dev was the first to tell (test of 2026-12-14, J33). Read from the SQL, as
 * drizzle-kit 1.0 RC writes it: a statement a person wrote another way may go unseen.
 */

/** As `@repo/schemas` names them, for the API and the console. */
export const MIGRATION_WARNING_KINDS = [
  "not_null_without_default",
  "set_not_null",
  "type_change",
  "drop_column",
  "drop_table",
] as const;

export type MigrationWarningKind = (typeof MIGRATION_WARNING_KINDS)[number];

export interface MigrationWarning {
  kind: MigrationWarningKind;
  /** The file of the migration, from the root of the repository. */
  path: string;
  table: string;
  /** None for a table dropped. */
  column?: string;
}

/** A name as drizzle-kit quotes it: it puts the name between quotes as it is. */
const NAME = String.raw`"([^"]+)"`;
/** A table, its schema before it when it is not `public`. */
const TABLE = String.raw`(?:"[^"]+"\.)?${NAME}`;

const ADD_COLUMN = new RegExp(String.raw`^ALTER TABLE ${TABLE} ADD COLUMN ${NAME}(.*)$`, "is");
const ALTER_COLUMN = new RegExp(
  String.raw`^ALTER TABLE ${TABLE} ALTER COLUMN ${NAME} SET (NOT NULL|DATA TYPE)\b`,
  "i",
);
const DROP_COLUMN = new RegExp(String.raw`^ALTER TABLE ${TABLE} DROP COLUMN ${NAME}`, "i");
const DROP_TABLE = new RegExp(String.raw`^DROP TABLE ${TABLE}`, "i");

/**
 * Whether a column added needs a value on each row already there: NOT NULL or a primary key, with
 * nothing that fills it (a default, an identity, a generated value, a serial). drizzle-kit writes
 * no NOT NULL beside those, but a person may.
 */
function needsValues(definition: string) {
  if (!/\bNOT NULL\b|\bPRIMARY KEY\b/i.test(definition)) return false;
  return !/\bDEFAULT\b|\bGENERATED\b|\b(?:small|big)?serial\b/i.test(definition);
}

/** The statements of a migration, without its comments: drizzle-kit breaks between two. */
function statementsOf(sql: string) {
  return sql
    .split("--> statement-breakpoint")
    .flatMap((part) => part.split(/;[ \t]*(?:\r?\n|$)/))
    .map((part) =>
      part
        .split(/\r?\n/)
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((statement) => statement !== "");
}

/** What one statement may do to the rows there, if anything. */
function warningOf(statement: string, path: string): MigrationWarning | undefined {
  const added = ADD_COLUMN.exec(statement);
  if (added) {
    return needsValues(added[3]!)
      ? { kind: "not_null_without_default", path, table: added[1]!, column: added[2]! }
      : undefined;
  }
  const altered = ALTER_COLUMN.exec(statement);
  if (altered) {
    const kind = altered[3]!.toUpperCase() === "NOT NULL" ? "set_not_null" : "type_change";
    return { kind, path, table: altered[1]!, column: altered[2]! };
  }
  const dropped = DROP_COLUMN.exec(statement);
  if (dropped) return { kind: "drop_column", path, table: dropped[1]!, column: dropped[2]! };
  const gone = DROP_TABLE.exec(statement);
  if (gone) return { kind: "drop_table", path, table: gone[1]! };
  return undefined;
}

/**
 * The warnings of a migration file, in the order of its statements, each once: drizzle-kit changes
 * a column's type twice when it makes an enum again (to text, then to the enum).
 */
export function migrationWarnings(path: string, sql: string): MigrationWarning[] {
  const warnings = new Map<string, MigrationWarning>();
  for (const statement of statementsOf(sql)) {
    const warning = warningOf(statement, path);
    if (!warning) continue;
    const key = JSON.stringify([warning.kind, warning.table, warning.column]);
    if (!warnings.has(key)) warnings.set(key, warning);
  }
  return [...warnings.values()];
}

/** What a warning says in the output of the step, in English as the rest of it. */
const SAID: Record<MigrationWarningKind, (table: string) => string> = {
  not_null_without_default: (table) =>
    `NOT NULL without a default, which fails when "${table}" has rows`,
  set_not_null: (table) => `set NOT NULL, which fails when a row of "${table}" has none`,
  type_change: () => "type changed, which fails when a value does not convert",
  drop_column: () => "dropped, with its values",
  drop_table: () => "dropped, with its rows",
};

/** The lines of the step's output that say them. */
export function warningLines(warnings: MigrationWarning[]) {
  if (warnings.length === 0) return "";
  return `Check before it is deployed:\n${warnings
    .map(
      (warning) =>
        `  ${warning.column === undefined ? warning.table : `${warning.table}.${warning.column}`}: ${SAID[warning.kind](warning.table)}\n`,
    )
    .join("")}`;
}
