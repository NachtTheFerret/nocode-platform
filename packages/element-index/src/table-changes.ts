import type { IndexedTable, TableColumn } from "./types";

// What a change of the tables does to the rows already there, read from their code before it is
// committed (gardening test of 2026-12-15, L5). The executor reads the same from the SQL of the
// migration (`migration-warnings.ts`), but once it is written, after the commit: Dev may have
// applied it by then, and the values of a column dropped are gone.

/** As the warnings of a migration name them; `drop_value` is a value an enum no longer takes. */
export type TableChangeKind =
  | "drop_table"
  | "drop_column"
  | "drop_value"
  | "set_not_null"
  | "not_null_without_default"
  | "type_change"
  | "add_unique"
  | "add_check";

export interface TableChange {
  kind: TableChangeKind;
  /** The file of the table, as it was before. */
  path: string;
  /** Its name in the database. */
  table: string;
  /** None for a table dropped, or a check of the table the code writes. */
  column?: string;
  /** The value an enum no longer takes. */
  value?: string;
  /**
   * What comes as this table or this column goes, of the same kind: drizzle-kit then asks whether
   * it is a rename before it writes anything.
   */
  arrives?: string[];
}

/** Two names Drizzle gives one type of Postgres: a serial is an integer with a default. */
const SAME_TYPE: Record<string, string> = {
  serial: "integer",
  smallserial: "smallint",
  bigserial: "bigint",
  decimal: "numeric",
};

/** What its type is in Postgres; undefined when the code does not say it here. */
function typeOf(column: TableColumn) {
  if (column.type === "inconnu") return undefined;
  // The values of a text are the code's only; those of a `pgEnum` are its type, whatever the
  // variable that holds it is called.
  const type = enumOf(column) ? "enum" : (SAME_TYPE[column.type] ?? column.type);
  return column.array ? `${type}[]` : type;
}

const TEXTS = new Set(["text", "varchar", "char"]);

/** The values of a column whose type is a `pgEnum` of its file: Postgres holds it to them. */
const enumOf = (column: TableColumn) => (TEXTS.has(column.type) ? undefined : column.values);

const holdsNull = (column: TableColumn) => !column.notNull && !column.primaryKey;

/** Its rules, one by one, with what each says: `min` and 0, `items.max` and 3. */
function rulesOf(column: TableColumn) {
  const { items, ...rules } = column.constraints ?? {};
  return new Set(
    [
      ...Object.entries(rules),
      ...Object.entries(items ?? {}).map(([key, value]) => [`items.${key}`, value]),
    ].map((rule) => JSON.stringify(rule)),
  );
}

/** What changes for the rows of a table that stays. */
function changesOf(before: IndexedTable, after: IndexedTable, table: string): TableChange[] {
  const was = new Map(before.columns.map((column) => [column.name, column]));
  const is = new Map(after.columns.map((column) => [column.name, column]));
  const gone = before.columns.filter((column) => !is.has(column.name));
  const come = after.columns.filter((column) => !was.has(column.name));
  const changes: TableChange[] = [];
  const add = (kind: TableChangeKind, column?: string, more: Partial<TableChange> = {}) =>
    changes.push({
      kind,
      path: before.path,
      table,
      ...(column === undefined ? {} : { column }),
      ...more,
    });

  for (const { name } of gone) {
    add(
      "drop_column",
      name,
      come.length > 0 ? { arrives: come.map((column) => column.name) } : undefined,
    );
  }
  // With a column gone, one that comes may be it under another name, its values kept.
  if (gone.length === 0) {
    for (const column of come) {
      if (column.required) add("not_null_without_default", column.name);
      // Without a default, the rows there hold null: no two are the same for Postgres.
      if (column.unique && (column.default !== undefined || column.defaultNow)) {
        add("add_unique", column.name);
      }
    }
  }
  for (const column of after.columns) {
    const former = was.get(column.name);
    if (!former) continue;
    const [from, to] = [typeOf(former), typeOf(column)];
    if (from !== undefined && to !== undefined && from !== to) add("type_change", column.name);
    const [held, taken] = [enumOf(former), enumOf(column)];
    if (held && taken) {
      for (const value of held) {
        if (!taken.includes(value)) add("drop_value", column.name, { value });
      }
    }
    if (holdsNull(former) && !holdsNull(column)) add("set_not_null", column.name);
    if (column.unique && !former.unique) add("add_unique", column.name);
    const rules = rulesOf(former);
    if ([...rulesOf(column)].some((rule) => !rules.has(rule))) add("add_check", column.name);
  }
  const checks = new Set((before.checks ?? []).map((check) => check.code));
  if ((after.checks ?? []).some((check) => !checks.has(check.code))) add("add_check");
  return changes;
}

/**
 * What the tables lose or ask more of between two states of their code, for the rows already
 * there. `before` and `after` hold the tables of the files that change, all of them: a table
 * moved to another file is the same table, known by its name in the database. One whose name is
 * not written as it is says nothing.
 */
export function tableChanges(
  before: readonly IndexedTable[],
  after: readonly IndexedTable[],
): TableChange[] {
  const named = (tables: readonly IndexedTable[]) =>
    new Map(tables.flatMap((table) => (table.name === undefined ? [] : [[table.name, table]])));
  const was = named(before);
  const is = named(after);
  const come = [...is.keys()].filter((name) => !was.has(name));
  // A name no longer written as it is may be that of any table gone.
  const unnamed = after.some((table) => table.name === undefined);
  return [...was].flatMap(([name, table]): TableChange[] => {
    const now = is.get(name);
    if (now) return changesOf(table, now, name);
    if (unnamed) return [];
    return [
      {
        kind: "drop_table",
        path: table.path,
        table: name,
        ...(come.length > 0 ? { arrives: come } : {}),
      },
    ];
  });
}
