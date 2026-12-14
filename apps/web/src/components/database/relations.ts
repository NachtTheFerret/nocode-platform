import type {
  AdminTablesTablesItem,
  AdminTablesTablesItemForeignKeysItemOnDelete,
} from "#src/api/generated/api.schemas";

// The relations of a table for the tab Données (gardening test of 2026-12-13, J9): a column that
// points at a row of another table is chosen among its rows, and shown by what names that row.

/**
 * The revision of the admin API that reads a page of rows by a list of values (`rows.in`), says
 * what deleting a row does to those that point at it (`tables.onDelete`), and adds rows by the
 * hundred (`rows.batch`).
 */
export const RELATIONS_REVISION = 15;

/** A text column of Postgres, which a person reads a row by. */
const TEXT = /^(?:text|citext|character varying|varchar|character|char)\b/;

/**
 * The column that names a row of a table to a person: its first column of text that is not a
 * key, nor a list of values, nor a pointer to another table (`nom` of the clients). None, and a
 * row is named by its key.
 */
export function labelColumnOf(table: AdminTablesTablesItem) {
  const pointing = new Set(table.foreignKeys.flatMap((key) => key.columns));
  return table.columns.find(
    (column) =>
      TEXT.test(column.type) &&
      !column.primaryKey &&
      !pointing.has(column.name) &&
      (column.values ?? []).length === 0,
  )?.name;
}

/** Where a column points: the table, its column there, and what deleting that row does. */
export interface Relation {
  table: AdminTablesTablesItem;
  column: string;
  onDelete: AdminTablesTablesItemForeignKeysItemOnDelete | undefined;
}

/**
 * Where a column of `table` points, when it is alone in a foreign key to a table the code
 * declares: a key of several columns is entered column by column, as text.
 */
export function relationOf(
  tables: readonly AdminTablesTablesItem[],
  table: AdminTablesTablesItem,
  column: string,
): Relation | undefined {
  const key = table.foreignKeys.find(
    (item) => item.columns.length === 1 && item.columns[0] === column,
  );
  const target = key && tables.find((item) => item.name === key.table);
  if (!key || !target) return undefined;
  return { table: target, column: key.foreignColumns[0]!, onDelete: key.onDelete };
}

/** What names a row: the text of its label column, else undefined (its key names it). */
export function labelOf(row: Record<string, unknown>, label: string | undefined) {
  const value = label === undefined ? undefined : row[label];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}
