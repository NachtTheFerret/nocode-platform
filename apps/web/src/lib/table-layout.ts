import {
  type ColumnOrderState,
  type ColumnPinningState,
  type ColumnSizingState,
  type ColumnVisibilityState,
  columnOrderingFeature,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  functionalUpdate,
  metaHelper,
  tableFeatures,
  type Updater,
} from "@tanstack/react-table";
import { useMemo } from "react";

import {
  type ColumnPreferences,
  getPreferences,
  setPreferences,
  setTablePreferences,
  usePreference,
} from "#src/lib/preferences";

// The layout of a table that its viewer arranges, kept in the preferences: which columns show, in
// which order, at which width, pinned to the left or not. Any table of the console can take it.

/** What a column says of itself: its name, in its header, in the panel of the columns, to a screen reader. */
export interface ColumnMeta {
  label: string;
}

/** The features of a table its viewer arranges. */
export const layoutFeatures = tableFeatures({
  columnVisibilityFeature,
  columnOrderingFeature,
  columnSizingFeature,
  columnResizingFeature,
  columnPinningFeature,
  columnMeta: metaHelper<ColumnMeta>(),
});

/** The narrowest and the widest a column is sized, with the pointer or the keyboard. */
export const MIN_WIDTH = 48;
export const MAX_WIDTH = 800;

export function clampWidth(width: number) {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));
}

/**
 * The layout of the table `tableId`, the same object until it changes, and what saves a change of
 * it. Every change saves the whole layout: a first change keeps the columns hidden by default.
 * `columnIds` and `defaultHidden` are constants of the table.
 */
export function useColumnLayout(
  tableId: string,
  columnIds: readonly string[],
  defaultHidden: readonly string[],
) {
  const layout = usePreference((preferences) => preferences.tables[tableId]);
  const state = useMemo(() => {
    const hidden = layout?.hidden ?? defaultHidden;
    const known = (layout?.order ?? []).filter((id) => columnIds.includes(id));
    return {
      columnVisibility: Object.fromEntries(
        columnIds.map((id) => [id, !hidden.includes(id)]),
      ) as ColumnVisibilityState,
      columnOrder: [...known, ...columnIds.filter((id) => !known.includes(id))] as ColumnOrderState,
      columnSizing: (layout?.sizes ?? {}) as ColumnSizingState,
      columnPinning: { start: layout?.pinned ?? [], end: [] } as ColumnPinningState,
    };
  }, [layout, columnIds, defaultHidden]);

  const save = (change: Partial<ColumnPreferences>) =>
    setTablePreferences(tableId, {
      order: state.columnOrder,
      hidden: columnIds.filter((id) => state.columnVisibility[id] === false),
      sizes: state.columnSizing,
      pinned: state.columnPinning.start ?? [],
      ...change,
    });

  return {
    state,
    save,
    /** Back to the layout of the table: its entry in the preferences goes. */
    reset: () =>
      setPreferences({
        tables: Object.fromEntries(
          Object.entries(getPreferences().tables).filter(([id]) => id !== tableId),
        ),
      }),
    onColumnVisibilityChange: (updater: Updater<ColumnVisibilityState>) => {
      const next = functionalUpdate(updater, state.columnVisibility);
      save({ hidden: columnIds.filter((id) => next[id] === false) });
    },
    onColumnOrderChange: (updater: Updater<ColumnOrderState>) =>
      save({ order: functionalUpdate(updater, state.columnOrder) }),
    onColumnSizingChange: (updater: Updater<ColumnSizingState>) =>
      save({
        sizes: Object.fromEntries(
          Object.entries(functionalUpdate(updater, state.columnSizing)).map(([id, width]) => [
            id,
            clampWidth(width),
          ]),
        ),
      }),
    onColumnPinningChange: (updater: Updater<ColumnPinningState>) =>
      save({ pinned: functionalUpdate(updater, state.columnPinning).start ?? [] }),
  };
}
