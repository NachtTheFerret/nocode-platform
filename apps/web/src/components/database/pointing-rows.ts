import { useQueries } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { getListEnvironmentRowsQueryOptions } from "#src/api/generated/api";
import type {
  AdminRowsRowsItem,
  AdminTablesTablesItem,
  AdminTablesTablesItemForeignKeysItemOnDelete,
} from "#src/api/generated/api.schemas";
import { RELATIONS_REVISION } from "#src/components/database/relations";
import type { EnvironmentPlace } from "#src/lib/links";
import { retryUnlessEnvironment } from "#src/lib/runs";

// What deleting rows does to the rows of other tables that point at them (gardening test of
// 2026-12-13, J10): counted before the deletion is confirmed, and said by what the key declares.

/** The rows of a table that point at the rows about to be deleted, by one of its keys. */
export interface Pointing {
  /** The table they are in. */
  table: string;
  /** The columns of their key. */
  columns: readonly string[];
  /** What deleting the row they point at does to them; unknown before revision 15. */
  onDelete: AdminTablesTablesItemForeignKeysItemOnDelete | undefined;
  count: number;
  /** One row deleted, by a key of one column: the value its rows hold, which shows them. */
  value?: unknown;
}

/** A value of a key in a filter: a text, a number, a boolean as the row holds it. */
const comparable = (value: unknown) =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? value
    : undefined;

/**
 * The rows of the other tables (or of this one) that point at `rows`, counted per key: one
 * request each, of one row, that reads the total. One row deleted is counted by `eq` on each
 * column of the key, any revision; several, by `in` on a key of one column, from revision 15;
 * a key of several columns for several rows is not counted. Undefined while the counts are read;
 * a count that fails is left out.
 */
export function usePointingRows({
  ids,
  revision,
  tables,
  table,
  rows,
  enabled,
}: {
  ids: EnvironmentPlace;
  revision: number;
  tables: readonly AdminTablesTablesItem[];
  table: AdminTablesTablesItem;
  rows: readonly AdminRowsRowsItem[];
  enabled: boolean;
}): Pointing[] | undefined {
  const asked = useMemo(() => {
    if (!enabled || rows.length === 0) return [];
    return tables.flatMap((other) =>
      other.foreignKeys
        .filter((key) => key.table === table.name)
        .flatMap((key) => {
          // The values of the key in each row deleted; a row with a null among them is pointed at
          // by none.
          const tuples = rows.flatMap((row) => {
            const values = key.foreignColumns.map((column) => comparable(row[column]));
            return values.includes(undefined) ? [] : [values];
          });
          const pointing = {
            table: other.name,
            columns: key.columns,
            onDelete: key.onDelete,
          };
          if (tuples.length === 1) {
            const [tuple] = tuples as [unknown[]];
            return [
              {
                ...pointing,
                ...(key.columns.length === 1 && { value: tuple[0] }),
                filters: key.columns.map((column, index) => ({
                  column,
                  op: "eq",
                  value: tuple[index],
                })),
              },
            ];
          }
          if (tuples.length > 1 && key.columns.length === 1 && revision >= RELATIONS_REVISION) {
            // Sorted, so that the same rows ask the same request whatever their order.
            const values = [...new Map(tuples.map(([value]) => [String(value), value]))]
              .toSorted(([a], [b]) => a.localeCompare(b))
              .map(([, value]) => value);
            return [
              { ...pointing, filters: [{ column: key.columns[0]!, op: "in", value: values }] },
            ];
          }
          return [];
        }),
    );
  }, [enabled, rows, tables, table, revision]);

  const combine = useCallback(
    (results: { data?: { total: number } | undefined; isPending: boolean }[]) =>
      results.some((result) => result.isPending)
        ? undefined
        : asked.flatMap(({ filters: _filters, ...pointing }, index) => {
            const count = results[index]?.data?.total ?? 0;
            return count > 0 ? [{ ...pointing, count }] : [];
          }),
    [asked],
  );
  return useQueries({
    queries: asked.map((item) =>
      getListEnvironmentRowsQueryOptions(
        ids.projectId,
        ids.environmentId,
        item.table,
        { limit: 1, filter: JSON.stringify(item.filters) },
        // Read each time the question opens: the rows may have changed since.
        { query: { retry: retryUnlessEnvironment, staleTime: 0, gcTime: 0 } },
      ),
    ),
    combine,
  });
}

/** « une ligne de orders » … « 3 lignes de orders ». */
function linesOf(pointing: Pointing) {
  return pointing.count === 1
    ? `1 ligne de ${pointing.table} renvoie`
    : `${pointing.count} lignes de ${pointing.table} renvoient`;
}

/**
 * What deleting the rows does to those that point at them, in a sentence: refused, deleted with
 * them, emptied, set to their default, or unknown before revision 15.
 */
export function pointingSaid(pointing: Pointing, deleted: number) {
  const one = pointing.count === 1;
  const them = deleted === 1 ? "celle-ci" : "celles-ci";
  const with_ = deleted === 1 ? "elle" : "elles";
  const columns = pointing.columns.join(", ");
  const start = `${linesOf(pointing)} à ${them} par ${columns}`;
  switch (pointing.onDelete) {
    case "no action":
    case "restrict": {
      return `${start} : le projet refusera la suppression. ${
        one ? "Changez-la ou supprimez-la" : "Changez-les ou supprimez-les"
      } d'abord.`;
    }
    case "cascade": {
      return `${start} : ${one ? "elle sera supprimée" : "elles seront supprimées"} avec ${with_}.`;
    }
    case "set null": {
      return `${start} : ${one ? "sa" : "leur"} colonne ${columns} sera vidée.`;
    }
    case "set default": {
      return `${start} : ${one ? "sa" : "leur"} colonne ${columns} reprendra sa valeur par défaut.`;
    }
    default: {
      return `${start}. Selon ce que le code déclare, le projet refusera la suppression, ou ${
        one ? "la supprimera ou la changera" : "les supprimera ou les changera"
      } avec ${with_}.`;
    }
  }
}

/** Whether the project will refuse the deletion while these rows point at it. */
export const refuses = (pointing: Pointing) =>
  pointing.onDelete === "no action" || pointing.onDelete === "restrict";
