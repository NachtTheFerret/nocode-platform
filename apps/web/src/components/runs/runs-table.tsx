import { useTable } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, Pin } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, useState } from "react";

import type { AdminRunsRunsItem } from "#src/api/generated/api.schemas";
import {
  DEFAULT_HIDDEN,
  RUN_COLUMN_IDS,
  RUN_COLUMNS,
  RUNS_TABLE,
} from "#src/components/runs/run-columns";
import { type RowMenuHandle, RowMenuTrigger } from "#src/components/runs/run-row-menu";
import { ColumnsPanel } from "#src/components/table/columns-panel";
import { ResizeHandle } from "#src/components/table/resize-handle";
import type { Change } from "#src/lib/changes";
import { fromControl, keepFocus } from "#src/lib/row-focus";
import { ORDER_SAID, type RunOrder } from "#src/lib/run-query";
import {
  clampWidth,
  layoutFeatures,
  MAX_WIDTH,
  MIN_WIDTH,
  useColumnLayout,
} from "#src/lib/table-layout";
import { cn } from "#src/lib/utils";

/** The width of the column of the menus, pinned to the right. */
const MENU_WIDTH = 48;

/**
 * A ref for a box that scrolls sideways: `data-more` while more of it is out of sight on the right,
 * which draws the edge of its column of menus. Set on the element, not in a state: a scroll renders
 * nothing.
 */
function markMore(element: HTMLElement | null) {
  if (!element) {
    return undefined;
  }
  const update = () =>
    element.toggleAttribute(
      "data-more",
      element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
    );
  update();
  element.addEventListener("scroll", update, { passive: true });
  const observer = new ResizeObserver(update);
  observer.observe(element);
  if (element.firstElementChild) {
    observer.observe(element.firstElementChild);
  }
  return () => {
    element.removeEventListener("scroll", update);
    observer.disconnect();
  };
}

const pinnedStyle = (column: {
  getIsPinned: () => false | "start" | "end";
  getStart: (position?: "start") => number;
}): CSSProperties =>
  column.getIsPinned() === "start"
    ? { position: "sticky", left: column.getStart("start"), zIndex: 1 }
    : {};

/**
 * The runs of a page, from a tablet up, in a table whose columns each viewer arranges: shown or
 * hidden, in their order, at their width, pinned or not. It sorts nothing: the order is the
 * server's, the most recent first, the only one the admin API gives; a sort of 50 runs would pass
 * for that of all. One stop of Tab for the rows (the arrows move between them), one for the menu of
 * the row that has it.
 */
export function RunsTable({
  runs,
  selected,
  changes,
  stale,
  menu,
  onSelect,
  onOpen,
  order = "recent",
}: {
  runs: AdminRunsRunsItem[];
  selected: string | undefined;
  /** Runs that came or changed since the last read: marked a moment. */
  changes: ReadonlyMap<string, Change>;
  /** The rows of the previous filters, while those of the new ones load. */
  stale: boolean;
  menu: RowMenuHandle;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  /** How the runs are sorted: the column it is by, and its way, said in its header. */
  order?: RunOrder;
}) {
  const sortedBy = order === "longest" || order === "shortest" ? "duration" : "createdAt";
  const descending = order === "recent" || order === "longest";
  const SortArrow = descending ? ArrowDown : ArrowUp;
  const layout = useColumnLayout(RUNS_TABLE, RUN_COLUMN_IDS, DEFAULT_HIDDEN);
  const table = useTable({
    features: layoutFeatures,
    columns: RUN_COLUMNS,
    data: runs,
    getRowId: (run) => run.id,
    columnResizeMode: "onEnd",
    defaultColumn: { minSize: MIN_WIDTH, maxSize: MAX_WIDTH },
    state: layout.state,
    onColumnVisibilityChange: layout.onColumnVisibilityChange,
    onColumnOrderChange: layout.onColumnOrderChange,
    onColumnSizingChange: layout.onColumnSizingChange,
    onColumnPinningChange: layout.onColumnPinningChange,
  });

  const onKeyDown = (event: KeyboardEvent<HTMLTableRowElement>, id: string) => {
    if (fromControl(event)) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onOpen(id);
    } else if (event.key === " ") {
      event.preventDefault();
      onSelect(id);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      // Not one-key shortcuts: with those turned off, the arrows still reach every row.
      event.preventDefault();
      const row = event.currentTarget;
      const next = event.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling;
      (next as HTMLElement | null)?.focus();
    }
  };
  // One row in the tab order: the last one with the focus, the chosen one, or the first.
  const [focused, setFocused] = useState<string>();
  const shown = (id: string | undefined) => id !== undefined && runs.some((run) => run.id === id);
  const focusable = shown(focused) ? focused : shown(selected) ? selected : runs[0]?.id;

  // The column of menus, pinned to the right: an edge, and a shadow while the table goes on under it.
  const menuColumn =
    "sticky right-0 z-2 px-1 text-right group-data-more/scroller:shadow-[inset_1px_0_0_var(--border),-12px_0_12px_-12px_var(--edge-shadow)]";

  return (
    <div
      ref={markMore}
      data-runs-list=""
      className="group/scroller min-w-0 overflow-x-auto overscroll-x-contain rounded-xl border"
    >
      <table
        className={cn(
          "w-full border-separate border-spacing-0 text-sm transition-opacity duration-base ease-move",
          // Dimmed past a short wait only: a fast answer never flickers.
          stale && "opacity-60 delay-wait",
        )}
        style={{ minWidth: table.getTotalSize() + MENU_WIDTH }}
        aria-label="Runs"
        aria-busy={stale}
        aria-rowcount={runs.length + 1}
      >
        <thead>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => {
                const label = header.column.columnDef.meta?.label ?? header.column.id;
                const pinned = header.column.getIsPinned();
                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-label={label}
                    aria-sort={
                      header.column.id === sortedBy
                        ? descending
                          ? "descending"
                          : "ascending"
                        : undefined
                    }
                    style={{ width: header.getSize(), ...pinnedStyle(header.column) }}
                    className={cn(
                      "group/th relative h-8 border-b bg-background px-3 text-left text-xs font-medium whitespace-nowrap text-muted-foreground select-none",
                      pinned && "shadow-[inset_-1px_0_0_var(--border)]",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1">
                      {pinned && <Pin aria-hidden className="size-3 shrink-0" />}
                      <span className="truncate">{label}</span>
                      {header.column.id === sortedBy && (
                        <SortArrow
                          aria-label={ORDER_SAID[order]}
                          className="size-3 shrink-0 text-primary"
                        />
                      )}
                    </span>
                    <ResizeHandle
                      label={label}
                      width={header.getSize()}
                      onPointerDown={header.getResizeHandler()}
                      onTouchStart={header.getResizeHandler()}
                      onResize={(width) =>
                        table.setColumnSizing((old) => ({
                          ...old,
                          [header.column.id]: clampWidth(width),
                        }))
                      }
                      active={header.column.getIsResizing()}
                    />
                  </th>
                );
              })}
              {/* Above the pinned columns: on a narrow screen they would cover its controls. */}
              <th
                style={{ width: MENU_WIDTH }}
                className={cn(menuColumn, "z-3 border-b bg-background")}
              >
                <ColumnsPanel table={table} save={layout.save} reset={layout.reset} />
              </th>
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => {
            const isSelected = row.id === selected;
            const tabIndex = row.id === focusable ? 0 : -1;
            return (
              <tr
                key={row.id}
                ref={keepFocus}
                aria-selected={isSelected}
                tabIndex={tabIndex}
                data-run={row.id}
                data-change={changes.get(row.id)}
                onClick={(event) => !fromControl(event) && onSelect(row.id)}
                onDoubleClick={(event) => !fromControl(event) && onOpen(row.id)}
                onKeyDown={(event) => onKeyDown(event, row.id)}
                onFocus={(event) => event.target === event.currentTarget && setFocused(row.id)}
                className={cn(
                  // No transition on a row: its highlight keeps up with the pointer and the keys.
                  "group/row cursor-pointer outline-none",
                  "[&>td]:h-(--row) [&>td]:border-b last:[&>td]:border-b-0",
                  // Opaque backgrounds: the pinned cells and the menus cover what scrolls under them.
                  isSelected
                    ? "[&>td]:bg-selected"
                    : "[&>td]:bg-background hover:[&>td]:bg-row-hover focus-visible:[&>td]:bg-row-focus active:[&>td]:bg-row-focus",
                  // A line above and below, in the colour of the focus ring: a shade alone is
                  // hardly seen, and the chosen row has a background of its own.
                  "focus-visible:[&>td]:inset-shadow-[0_2px_0_var(--ring),0_-2px_0_var(--ring)]",
                  // The bar of the chosen row, drawn over its first cell, pinned or not.
                  "[&>td:first-child]:relative",
                  isSelected &&
                    "[&>td:first-child]:after:absolute [&>td:first-child]:after:inset-y-0 [&>td:first-child]:after:left-0 [&>td:first-child]:after:w-0.5 [&>td:first-child]:after:bg-selected-border",
                  // What a read changed: a tint that fades, once.
                  "data-change:[&>td]:animate-flash",
                )}
              >
                {row.getVisibleCells().map((cell) => (
                  <td
                    key={cell.id}
                    style={{ width: cell.column.getSize(), ...pinnedStyle(cell.column) }}
                    className={cn(
                      "max-w-0 truncate px-3 whitespace-nowrap",
                      cell.column.getIsPinned() && "shadow-[inset_-1px_0_0_var(--border)]",
                    )}
                  >
                    <table.FlexRender cell={cell} />
                  </td>
                ))}
                <td className={menuColumn}>
                  <RowMenuTrigger menu={menu} run={row.original} tabIndex={tabIndex} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
