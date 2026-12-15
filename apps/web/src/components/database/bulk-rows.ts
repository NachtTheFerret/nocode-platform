import type { AdminTablesTablesItem } from "#src/api/generated/api.schemas";
import {
  kindOf,
  numberKindOf,
  numberOf,
  pastedDateOf,
} from "#src/components/database/column-kinds";
import { i18n } from "#src/i18n/i18n";
import { delimiterOf, parseCsv } from "#src/lib/csv";

// Rows pasted to be added at once (gardening test of 2026-12-13, J11): a list of objects in JSON,
// or rows copied from a spreadsheet or a CSV file, the names of the columns on the first line.

/** The rows of a request at most, all added or none, as the admin API takes them (revision 15). */
export const ROWS_PER_REQUEST = 100;

/** The rows pasted at most, sent by the hundred (K18): past it, a field is no way to add them. */
const MAX_PASTED_ROWS = 10_000;

/** The rows read from what was pasted, and the columns they give, in the order of the table. */
export interface BulkRows {
  rows: Record<string, unknown>[];
  columns: string[];
  /** Where they were read from: said under the field. */
  format: "json" | "csv";
  /** The values sent otherwise than as pasted, and the first of them; none when all are as pasted. */
  converted?: { count: number; from: string; to: string };
}

export type BulkReading = BulkRows | { error: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The rows of a list in JSON: each an object, or one object alone. */
function fromJson(text: string): { rows: Record<string, unknown>[] } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { error: i18n.t("database:pasted.notJson", { why: (error as Error).message }) };
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const wrong = items.findIndex((item) => !isObject(item));
  if (wrong >= 0) {
    return {
      error: i18n.t("database:pasted.notObject", { position: wrong + 1 }),
    };
  }
  return { rows: items as Record<string, unknown>[] };
}

/** The lines of a CSV that hold something, the one of the names of the columns first. */
const csvLines = (text: string) =>
  parseCsv(text).filter((cells) => cells.some((cell) => cell.trim() !== ""));

/**
 * The rows of a CSV or of cells copied from a spreadsheet (tabs): the first line names the
 * columns; an empty cell gives no value, which leaves its column to its default.
 */
function fromCsv(text: string): { rows: Record<string, unknown>[] } | { error: string } {
  const [names = [], ...cells] = csvLines(text);
  const header = names.map((name) => name.trim());
  const empty = header.findIndex((name) => name === "");
  if (empty >= 0) return { error: i18n.t("database:pasted.unnamed", { position: empty + 1 }) };
  const twice = header.find((name, index) => header.indexOf(name) !== index);
  if (twice !== undefined) return { error: i18n.t("database:pasted.twice", { name: twice }) };
  const long = cells.findIndex((row) => row.length > header.length);
  if (long >= 0) {
    return {
      error: i18n.t("database:pasted.tooLong", {
        row: long + 1,
        values: cells[long]!.length,
        columns: header.length,
      }),
    };
  }
  return {
    rows: cells.map((row) =>
      Object.fromEntries(
        row.flatMap((cell, index) => (cell === "" ? [] : [[header[index]!, cell] as const])),
      ),
    ),
  };
}

/**
 * The dates and the numbers of the rows as Postgres reads them: a spreadsheet in French writes
 * `05/12/2026` and `1200,50`. The first date that is none is refused; a number that is none is
 * left to the project, which says it with its row.
 */
function converted(
  rows: Record<string, unknown>[],
  table: AdminTablesTablesItem,
): Pick<BulkRows, "rows" | "converted"> | { error: string } {
  const types = new Map(table.columns.map((column) => [column.name, column.type]));
  let count = 0;
  let first: { from: string; to: string } | undefined;
  const read: Record<string, unknown>[] = [];
  for (const [index, row] of rows.entries()) {
    const next = { ...row };
    for (const [name, value] of Object.entries(row)) {
      if (typeof value !== "string") continue;
      const type = types.get(name)!;
      const kind = kindOf(type);
      const number = numberKindOf(type);
      let sent: string | undefined = value;
      if (kind === "date" || kind === "timestamp" || kind === "instant") {
        sent = pastedDateOf(kind, value);
        if (sent === undefined) {
          const at = { row: index + 1, column: name, value };
          return {
            error:
              kind === "date"
                ? i18n.t("database:pasted.notDate", at)
                : i18n.t("database:pasted.notDateTime", at),
          };
        }
      } else if (number) {
        sent = numberOf(value, number) ?? value;
      }
      if (sent === value) continue;
      next[name] = sent;
      count += 1;
      first ??= { from: value, to: sent };
    }
    read.push(next);
  }
  return { rows: read, ...(first ? { converted: { count, ...first } } : {}) };
}

const formatOf = (trimmed: string) => (/^[[{]/.test(trimmed) ? "json" : "csv");

/**
 * What was pasted without its first `added` rows, which are in the table: sent again, they would be
 * there twice. The others as they were pasted, their dates and numbers not converted.
 */
export function rowsLeft(text: string, added: number) {
  if (formatOf(text.trim()) === "json") {
    return JSON.stringify([JSON.parse(text)].flat().slice(added), null, 2);
  }
  const delimiter = delimiterOf(text);
  const written = (cell: string) =>
    cell.includes(delimiter) || /["\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  const [names = [], ...rows] = csvLines(text);
  return [names, ...rows.slice(added)]
    .map((cells) => `${cells.map(written).join(delimiter)}\n`)
    .join("");
}

/**
 * The rows of what was pasted, for the table: JSON when it starts as a list or an object, a CSV or
 * cells of a spreadsheet otherwise. Refused, with what to change: a column the table does not
 * have, no row, more than 10,000, a date that is none. Undefined while nothing is pasted.
 */
export function readBulkRows(text: string, table: AdminTablesTablesItem): BulkReading | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const format = formatOf(trimmed);
  const read = format === "json" ? fromJson(trimmed) : fromCsv(text);
  if ("error" in read) return read;
  const { rows } = read;
  if (rows.length === 0) {
    return {
      error:
        format === "json"
          ? i18n.t("database:pasted.emptyList")
          : i18n.t("database:pasted.onlyNames"),
    };
  }
  if (rows.length > MAX_PASTED_ROWS) {
    return {
      error: i18n.t("database:pasted.tooMany", { max: MAX_PASTED_ROWS, count: rows.length }),
    };
  }
  const known = new Set(table.columns.map((column) => column.name));
  const used = new Set(rows.flatMap((row) => Object.keys(row)));
  const unknown = [...used].filter((name) => !known.has(name));
  if (unknown.length > 0) {
    return {
      error: i18n.t("database:pasted.unknown", {
        count: unknown.length,
        table: table.name,
        names: unknown.join(", "),
      }),
    };
  }
  const sent = converted(rows, table);
  if ("error" in sent) return sent;
  return {
    ...sent,
    columns: table.columns.map((column) => column.name).filter((name) => used.has(name)),
    format,
  };
}
