// A value for the rows already there of a column that a migration adds NOT NULL without a
// default: drizzle-kit writes `ADD COLUMN "c" text NOT NULL`, which fails on a table that has rows
// (test of 2026-12-14, J33).

/** A text as a literal of SQL, its quotes doubled. Postgres casts it to the column's type. */
export const sqlText = (value: string) => `'${value.replaceAll("'", "''")}'`;

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The migration with a value for the rows already there of a column it adds NOT NULL without a
 * default: the value as the column's default in its statement, dropped by the statement after it.
 * The column ends as the schema and its snapshot say (NOT NULL, no default), and each row there
 * holds the value. Postgres casts the text to the column's type: a number, a day, `true`, a value
 * of an enum; one it cannot cast fails the migration, which then says so.
 *
 * Undefined when the migration holds no such statement for the column, as drizzle-kit writes it:
 * changed by hand since, or given a default already.
 */
export function withValueForRows(sql: string, table: string, column: string, value: string) {
  const statement = new RegExp(
    String.raw`^(ALTER TABLE ((?:"[^"\n]+"\.)?"${escaped(table)}") ADD COLUMN "${escaped(column)}" [^\n;]*?)( NOT NULL[^\n;]*;)`,
    "m",
  );
  const found = statement.exec(sql);
  if (!found || /\bDEFAULT\b/i.test(found[1]!)) return undefined;
  const [whole, head, tableName, tail] = found;
  const written =
    `${head} DEFAULT ${sqlText(value)}${tail}\n` +
    "--> statement-breakpoint\n" +
    `ALTER TABLE ${tableName} ALTER COLUMN "${column}" DROP DEFAULT;`;
  return sql.slice(0, found.index) + written + sql.slice(found.index + whole.length);
}
