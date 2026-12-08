import type { AdminTablesTablesItem } from "#src/api/generated/api.schemas";

type Table = AdminTablesTablesItem;

/** The sizes the diagram is drawn with, in CSS pixels. */
export const BOX_WIDTH = 240;
export const HEADER_HEIGHT = 36;
export const ROW_HEIGHT = 24;
const COLUMN_GAP = 120;
const ROW_GAP = 32;

export interface PlacedTable {
  table: Table;
  x: number;
  y: number;
  height: number;
}

export interface Relation {
  /** The table that holds the foreign key: the many side. */
  from: string;
  /** The table it points at: the one side. */
  to: string;
  columns: string[];
  foreignColumns: string[];
  /** A key unique on its own (the primary key of `from`, whole): one to one. */
  one: boolean;
}

export interface Diagram {
  tables: PlacedTable[];
  relations: Relation[];
  width: number;
  height: number;
}

/**
 * The tables in columns: a table pointed at stands left of those that point at it, so that each
 * line goes from right to left; in a column, by name. A table in a cycle of keys stays in the
 * column it had reached.
 */
export function diagramOf(tables: readonly Table[]): Diagram {
  const names = new Set(tables.map((table) => table.name));
  const depth = new Map<string, number>(tables.map((table) => [table.name, 0]));
  // As many passes as tables: a longer chain is a cycle, which stops growing there.
  for (let pass = 0; pass < tables.length; pass += 1) {
    let moved = false;
    for (const table of tables) {
      for (const key of table.foreignKeys) {
        if (!names.has(key.table) || key.table === table.name) continue;
        const wanted = (depth.get(key.table) ?? 0) + 1;
        if (wanted > (depth.get(table.name) ?? 0) && wanted < tables.length) {
          depth.set(table.name, wanted);
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  const columns = new Map<number, Table[]>();
  for (const table of tables) {
    const column = depth.get(table.name) ?? 0;
    columns.set(column, [...(columns.get(column) ?? []), table]);
  }
  const placed: PlacedTable[] = [];
  let height = 0;
  for (const [column, list] of [...columns].toSorted(([a], [b]) => a - b)) {
    let y = 0;
    for (const table of list.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      const boxHeight = HEADER_HEIGHT + table.columns.length * ROW_HEIGHT;
      placed.push({ table, x: column * (BOX_WIDTH + COLUMN_GAP), y, height: boxHeight });
      y += boxHeight + ROW_GAP;
    }
    height = Math.max(height, y - ROW_GAP);
  }
  const width = Math.max(0, ...placed.map((item) => item.x + BOX_WIDTH));
  const relations = tables.flatMap((table) =>
    table.foreignKeys
      .filter((key) => names.has(key.table))
      .map((key) => ({
        from: table.name,
        to: key.table,
        columns: key.columns,
        foreignColumns: key.foreignColumns,
        one:
          key.columns.length === table.primaryKey.length &&
          key.columns.every((column) => table.primaryKey.includes(column)),
      })),
  );
  return { tables: placed, relations, width, height };
}
