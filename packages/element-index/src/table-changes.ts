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

/**
 * What the conversion to another type takes from the values it takes in: Postgres rounds or cuts
 * them without a word, as drizzle-kit always writes it as a cast (test of 2026-12-16, N2).
 * `integer`, to the unit; `decimals` and `digits`, to so many of them; `length`, to so many
 * characters; `date`, without the time; `time`, without the date.
 */
export interface TypeLoss {
  to: "integer" | "decimals" | "digits" | "length" | "date" | "time";
  /** How many decimals, digits or characters it keeps. */
  size?: number;
  /** It also fails on a value that does not convert: they are texts. */
  fails?: true;
}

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
  /** What the new type of a column takes from its values; none when it converts them whole. */
  loss?: TypeLoss;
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

/** The digits a number holds, and those after its point; undefined for what is no number. */
function digitsOf({ type, size }: TableColumn) {
  switch (SAME_TYPE[type] ?? type) {
    case "smallint":
      return { digits: 5, decimals: 0 };
    case "integer":
      return { digits: 10, decimals: 0 };
    case "bigint":
      return { digits: 19, decimals: 0 };
    case "real":
      return { digits: 6, decimals: Infinity };
    case "doublePrecision":
      return { digits: 15, decimals: Infinity };
    case "numeric":
      // Without a precision, Postgres keeps them all; with one, none after the point by default.
      return size?.precision === undefined
        ? { digits: Infinity, decimals: Infinity }
        : { digits: size.precision, decimals: size.scale ?? 0 };
    default:
      return undefined;
  }
}

/** The most characters a value takes once written as a text, for the types that have a bound. */
const WIDTHS: Record<string, number> = {
  boolean: 5,
  smallint: 6,
  integer: 11,
  bigint: 20,
  uuid: 36,
  date: 10,
  time: 15,
  timestamp: 32,
};

function widthOf(column: TableColumn) {
  const type = SAME_TYPE[column.type] ?? column.type;
  if (type === "text") return Infinity;
  if (type === "varchar") return column.size?.length ?? Infinity;
  if (type === "char") return column.size?.length ?? 1;
  const values = enumOf(column);
  // Counted in code points, as Postgres counts its characters.
  if (values) return Math.max(0, ...values.map((value) => Array.from(value).length));
  const digits = type === "numeric" ? digitsOf(column)?.digits : undefined;
  // Its sign, its point, and the zero before it.
  return WIDTHS[type] ?? (digits === undefined ? Infinity : digits + 3);
}

/** What a column loses of its values as it takes another type or size, if anything. */
function lossOf(former: TableColumn, column: TableColumn): TypeLoss | undefined {
  // One value made a list, or a list one value: another thing than a size.
  if (former.array !== column.array) return undefined;
  const text = TEXTS.has(former.type);
  const type = SAME_TYPE[column.type] ?? column.type;
  if (type === "varchar" || type === "char") {
    const size = widthOf(column);
    return widthOf(former) > size ? { to: "length", size } : undefined;
  }
  const fails = text ? { fails: true as const } : {};
  if (type === "date" || type === "time") {
    return text || former.type === "timestamp" ? { to: type, ...fails } : undefined;
  }
  const to = digitsOf(column);
  const from = text ? { digits: Infinity, decimals: Infinity } : digitsOf(former);
  if (!to || !from) return undefined;
  if (type === "real" || type === "doublePrecision") {
    return from.digits > to.digits ? { to: "digits", size: to.digits, ...fails } : undefined;
  }
  // A text that holds decimals is refused by an integer, where it is rounded by a decimal.
  if (from.decimals <= to.decimals || (text && type !== "numeric")) return undefined;
  return to.decimals === 0
    ? { to: "integer", ...fails }
    : { to: "decimals", size: to.decimals, ...fails };
}

/** Whether a decimal keeps its name and takes fewer digits before its point: a large one fails. */
function narrows(former: TableColumn, column: TableColumn) {
  const [from, to] = [digitsOf(former), digitsOf(column)];
  if (!from || !to || to.digits === Infinity) return false;
  return from.digits === Infinity || to.digits - to.decimals < from.digits - from.decimals;
}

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
    if (from !== undefined && to !== undefined) {
      const loss = lossOf(former, column);
      if (from !== to || loss || narrows(former, column)) {
        add("type_change", column.name, loss && { loss });
      }
    }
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
