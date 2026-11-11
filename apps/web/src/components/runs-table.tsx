import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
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
  createColumnHelper,
  type ReactTable,
  tableFeatures,
  type Updater,
  useTable,
} from "@tanstack/react-table";
import {
  ArrowDown,
  ArrowUp,
  Columns3,
  Copy,
  Ellipsis,
  ExternalLink,
  Filter,
  Pin,
  PinOff,
  RotateCcw,
} from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type MouseEvent, useMemo, useState } from "react";

import type { AdminRunsRunsItem } from "#src/api/generated/api.schemas";
import { RunStatusLabel } from "#src/components/status";
import { Elapsed, Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { announce } from "#src/lib/announce";
import { copyText } from "#src/lib/clipboard";
import { type ColumnPreferences, setTablePreferences, usePreferences } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

const TABLE = "runs";
const MIN_WIDTH = 48;

const features = tableFeatures({
  columnVisibilityFeature,
  columnOrderingFeature,
  columnSizingFeature,
  columnResizingFeature,
  columnPinningFeature,
});
const helper = createColumnHelper<typeof features, AdminRunsRunsItem>();

/** The columns a viewer may hide, move, size and pin; what each one says of a run. */
const COLUMNS = helper.columns([
  helper.accessor("status", {
    id: "status",
    header: "Statut",
    size: 170,
    minSize: MIN_WIDTH,
    cell: (info) => <RunStatusLabel status={info.getValue()} />,
  }),
  helper.accessor("workflow", {
    id: "workflow",
    header: "Workflow",
    size: 200,
    minSize: MIN_WIDTH,
    cell: (info) => <span className="font-mono text-[0.8rem]">{info.getValue()}</span>,
  }),
  helper.accessor("version", {
    id: "version",
    header: "v",
    size: 56,
    minSize: MIN_WIDTH,
    cell: (info) => <span className="font-mono text-muted-foreground">{info.getValue()}</span>,
  }),
  helper.accessor("id", {
    id: "id",
    header: "Id",
    size: 140,
    minSize: MIN_WIDTH,
    cell: (info) => (
      <code title={info.getValue()} className="font-mono text-xs text-muted-foreground">
        {info.getValue().slice(0, 8)}…{info.getValue().slice(-4)}
      </code>
    ),
  }),
  helper.accessor("createdAt", {
    id: "createdAt",
    header: "Démarré",
    size: 160,
    minSize: MIN_WIDTH,
    cell: (info) => <Time value={info.getValue()} />,
  }),
  helper.accessor("finishedAt", {
    id: "finishedAt",
    header: "Fini",
    size: 160,
    minSize: MIN_WIDTH,
    cell: (info) => <Time value={info.getValue()} />,
  }),
  helper.display({
    id: "duration",
    header: "Durée",
    size: 110,
    minSize: MIN_WIDTH,
    cell: ({ row }) => (
      <span
        className={cn("font-mono", row.original.finishedAt === null && "text-muted-foreground")}
        title={
          row.original.finishedAt === null ? "Jusqu'à maintenant : il n'est pas fini" : undefined
        }
      >
        <Elapsed from={row.original.createdAt} to={row.original.finishedAt} />
      </span>
    ),
  }),
  helper.accessor("wakeAt", {
    id: "wakeAt",
    header: "Prochain réveil",
    size: 160,
    minSize: MIN_WIDTH,
    cell: (info) => <Time value={info.getValue()} />,
  }),
]);

const LABELS: Record<string, string> = {
  status: "Statut",
  workflow: "Workflow",
  version: "Version",
  id: "Id",
  createdAt: "Démarré",
  finishedAt: "Fini",
  duration: "Durée",
  wakeAt: "Prochain réveil",
};
const DEFAULT_HIDDEN = ["finishedAt", "wakeAt"];
const ALL = COLUMNS.map((column) => column.id!);

function apply<T>(updater: Updater<T>, old: T): T {
  return typeof updater === "function" ? (updater as (old: T) => T)(old) : updater;
}

/**
 * An event from a control inside a row (its menu, a link) belongs to that control. So does one
 * from outside the row, which React brings through a portal: from the popup of its menu.
 */
function fromControl(event: KeyboardEvent | MouseEvent) {
  const target = event.target as HTMLElement;
  return (
    target !== event.currentTarget &&
    (!(event.currentTarget as HTMLElement).contains(target) ||
      target.closest('button, a[href], [role="menuitem"]') !== null)
  );
}

/**
 * A row that leaves the page with the focus in it (a live read, a run gone from its filter) hands
 * it to the row now in its place, or to the heading of the page: never to the document.
 */
function keepFocus(row: HTMLTableRowElement | null) {
  if (row === null) {
    return undefined;
  }
  const rows = row.parentElement as HTMLTableSectionElement;
  // React detaches the ref before it removes the row: the focus is still in it.
  return () => {
    if (!row.contains(document.activeElement)) {
      return;
    }
    const index = row.sectionRowIndex;
    queueMicrotask(() => {
      if (document.activeElement !== null && document.activeElement !== document.body) {
        return;
      }
      const next = rows.isConnected ? rows.rows[Math.min(index, rows.rows.length - 1)] : undefined;
      (next ?? document.querySelector<HTMLElement>("main h1"))?.focus();
    });
  };
}

/**
 * The runs of a page, in a table whose columns each viewer arranges: shown or hidden, in their
 * order, at their width, pinned or not. It sorts nothing: the order is the server's, the most
 * recent first, the only one the admin API gives; a sort of 50 runs would pass for that of all.
 */
export function RunsTable({
  runs,
  selected,
  fresh,
  stale,
  onSelect,
  onOpen,
  linkOf,
  onFilterWorkflow,
}: {
  runs: AdminRunsRunsItem[];
  selected: string | undefined;
  /** Runs that changed since the last read: marked a moment. */
  fresh: Set<string>;
  /** The rows of the previous filters, while those of the new ones load. */
  stale: boolean;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  linkOf: (id: string) => string;
  onFilterWorkflow: (workflow: string) => void;
}) {
  const preferences = usePreferences();
  const layout = preferences.tables[TABLE];
  const state = useMemo(() => {
    const hidden = layout?.hidden ?? DEFAULT_HIDDEN;
    const known = (layout?.order ?? []).filter((id) => ALL.includes(id));
    return {
      columnVisibility: Object.fromEntries(
        ALL.map((id) => [id, !hidden.includes(id)]),
      ) as ColumnVisibilityState,
      columnOrder: [...known, ...ALL.filter((id) => !known.includes(id))] as ColumnOrderState,
      columnSizing: (layout?.sizes ?? {}) as ColumnSizingState,
      columnPinning: { start: layout?.pinned ?? [], end: [] } as ColumnPinningState,
    };
  }, [layout]);
  // Every change saves the whole layout: a first change keeps the columns hidden by default.
  const save = (change: Partial<ColumnPreferences>) =>
    setTablePreferences(TABLE, {
      order: state.columnOrder,
      hidden: ALL.filter((id) => state.columnVisibility[id] === false),
      sizes: state.columnSizing,
      pinned: state.columnPinning.start ?? [],
      ...change,
    });

  const table = useTable({
    features,
    columns: COLUMNS,
    data: runs,
    getRowId: (run) => run.id,
    columnResizeMode: "onEnd",
    state,
    onColumnVisibilityChange: (updater) => {
      const next = apply(updater, state.columnVisibility);
      save({ hidden: ALL.filter((id) => next[id] === false) });
    },
    onColumnOrderChange: (updater) => save({ order: apply(updater, state.columnOrder) }),
    onColumnSizingChange: (updater) =>
      save({
        sizes: Object.fromEntries(
          Object.entries(apply(updater, state.columnSizing)).map(([id, width]) => [
            id,
            Math.max(MIN_WIDTH, width),
          ]),
        ),
      }),
    onColumnPinningChange: (updater) =>
      save({ pinned: apply(updater, state.columnPinning).start ?? [] }),
  });

  const pinnedStyle = (column: {
    getIsPinned: () => false | "start" | "end";
    getStart: (position?: "start") => number;
  }): CSSProperties =>
    column.getIsPinned() === "start"
      ? { position: "sticky", left: column.getStart("start"), zIndex: 1 }
      : {};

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

  return (
    <div className="min-w-0">
      <div className="overflow-x-auto">
        <table
          className={cn("w-full border-separate border-spacing-0 text-sm", stale && "opacity-60")}
          style={{ minWidth: table.getTotalSize() + 48 }}
          aria-label="Runs"
          aria-busy={stale}
          aria-rowcount={runs.length + 1}
        >
          <thead>
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {group.headers.map((header) => {
                  const label = LABELS[header.column.id] ?? header.column.id;
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      aria-label={label}
                      aria-sort={header.column.id === "createdAt" ? "descending" : undefined}
                      style={{ width: header.getSize(), ...pinnedStyle(header.column) }}
                      className={cn(
                        "group/th relative h-8 border-b bg-background px-3 text-left text-xs font-medium whitespace-nowrap text-muted-foreground select-none",
                        header.column.getIsPinned() &&
                          "bg-card shadow-[inset_-1px_0_0_var(--border)]",
                      )}
                    >
                      <span className="inline-flex items-center gap-1">
                        {header.column.getIsPinned() && <Pin aria-hidden className="size-3" />}
                        <table.FlexRender header={header} />
                        {header.column.id === "createdAt" && (
                          <ArrowDown
                            aria-label="du plus récent au plus ancien"
                            className="size-3 text-primary"
                          />
                        )}
                      </span>
                      <ResizeHandle
                        label={label}
                        width={header.getSize()}
                        onPointerDown={header.getResizeHandler()}
                        onTouchStart={header.getResizeHandler()}
                        onResize={(delta) =>
                          table.setColumnSizing((old) => ({
                            ...old,
                            [header.column.id]: Math.max(MIN_WIDTH, header.getSize() + delta),
                          }))
                        }
                        active={header.column.getIsResizing()}
                      />
                    </th>
                  );
                })}
                {/* Above the pinned columns: on a narrow screen they would cover its controls. */}
                <th className="sticky right-0 z-2 w-12 border-b bg-background">
                  <ColumnsPanel table={table} save={save} />
                </th>
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => {
              const isSelected = row.id === selected;
              return (
                <tr
                  key={row.id}
                  ref={keepFocus}
                  aria-selected={isSelected}
                  tabIndex={row.id === focusable ? 0 : -1}
                  data-run={row.id}
                  onClick={(event) => !fromControl(event) && onSelect(row.id)}
                  onDoubleClick={(event) => !fromControl(event) && onOpen(row.id)}
                  onKeyDown={(event) => onKeyDown(event, row.id)}
                  onFocus={(event) => event.target === event.currentTarget && setFocused(row.id)}
                  className={cn(
                    "group/row cursor-pointer outline-none",
                    "[&>td]:h-(--row) [&>td]:border-b [&>td]:bg-background hover:[&>td]:bg-muted/40 focus-visible:[&>td]:bg-muted/60",
                    // A line above and below, in the colour of the focus ring: a shade alone is
                    // hardly seen, and the chosen row has a background of its own.
                    "focus-visible:[&>td]:inset-shadow-[0_2px_0_var(--ring),0_-2px_0_var(--ring)]",
                    isSelected &&
                      "[&>td]:bg-accent! [&>td:first-child]:shadow-[inset_2px_0_0_var(--primary)]",
                    fresh.has(row.id) && "motion-safe:[&>td]:animate-[pulse_1.2s_ease-out_1]",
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
                  <td className="sticky right-0 z-2 w-12 px-1 text-right">
                    <RowMenu
                      run={row.original}
                      link={linkOf(row.id)}
                      onOpen={() => onOpen(row.id)}
                      onFilterWorkflow={() => onFilterWorkflow(row.original.workflow)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Drag to size a column, or arrows when it has the focus: the keyboard sizes it too. */
function ResizeHandle({
  label,
  width,
  onPointerDown,
  onTouchStart,
  onResize,
  active,
}: {
  label: string;
  width: number;
  onPointerDown: (event: unknown) => void;
  onTouchStart: (event: unknown) => void;
  onResize: (delta: number) => void;
  active: boolean;
}) {
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Largeur de la colonne ${label}`}
      aria-valuenow={Math.round(width)}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={800}
      aria-valuetext={`${Math.round(width)} pixels`}
      tabIndex={0}
      onPointerDown={(event) => {
        event.stopPropagation();
        onPointerDown(event.nativeEvent);
      }}
      onTouchStart={(event) => onTouchStart(event.nativeEvent)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          onResize(event.key === "ArrowLeft" ? -16 : 16);
        }
      }}
      className={cn(
        "absolute top-1 right-0 bottom-1 w-1.5 cursor-col-resize touch-none rounded opacity-0 outline-none group-hover/th:opacity-100 hover:bg-primary/60 focus-visible:bg-primary focus-visible:opacity-100",
        active && "bg-primary opacity-100",
      )}
    />
  );
}

function ColumnsPanel({
  table,
  save,
}: {
  table: ReactTable<typeof features, AdminRunsRunsItem>;
  save: (change: Partial<ColumnPreferences>) => void;
}) {
  const columns = new Map(table.getAllLeafColumns().map((column) => [column.id, column]));
  const order = table.state.columnOrder;
  // As the table draws them: the pinned columns first, in the order they were pinned.
  const pinned = (table.state.columnPinning.start ?? []).filter((id) => columns.has(id));
  const free = order.filter((id) => !pinned.includes(id));
  // A column moves among those of its kind: a pinned one among the pinned, which the order of the
  // others does not touch.
  const move = (id: string, by: number) => {
    const group = pinned.includes(id) ? pinned : free;
    const index = group.indexOf(id);
    const target = index + by;
    if (index < 0 || target < 0 || target >= group.length) {
      return;
    }
    const next = [...group];
    next.splice(index, 1);
    next.splice(target, 0, id);
    if (group === pinned) {
      save({ pinned: next });
      return;
    }
    // The pinned columns keep their place in the order: unpinned, they go back to it.
    let slot = 0;
    save({ order: order.map((other) => (pinned.includes(other) ? other : next[slot++]!)) });
  };
  return (
    <Popover.Root>
      <Popover.Trigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Colonnes : afficher, masquer, ordonner, épingler"
          />
        }
      >
        <Columns3 aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="end" className="z-50">
          <Popover.Popup className="w-72 rounded-lg border bg-popover p-2 text-sm text-popover-foreground shadow-xl outline-none">
            <Popover.Title className="px-2 pt-1 pb-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">
              Colonnes
            </Popover.Title>
            <ul className="space-y-0.5">
              {[...pinned, ...free]
                .flatMap((id) => columns.get(id) ?? [])
                .map((column) => {
                  const label = LABELS[column.id] ?? column.id;
                  const pinned = column.getIsPinned() === "start";
                  return (
                    <li
                      key={column.id}
                      className="flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-muted/50"
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1">
                        <input
                          type="checkbox"
                          checked={column.getIsVisible()}
                          onChange={(event) => column.toggleVisibility(event.target.checked)}
                          className="accent-primary"
                        />
                        <span className="truncate">{label}</span>
                      </label>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Monter ${label}`}
                        onClick={() => move(column.id, -1)}
                      >
                        <ArrowUp aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Descendre ${label}`}
                        onClick={() => move(column.id, 1)}
                      >
                        <ArrowDown aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={pinned ? `Désépingler ${label}` : `Épingler ${label} à gauche`}
                        aria-pressed={pinned}
                        onClick={() => column.pin(pinned ? false : "start")}
                      >
                        {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
                      </Button>
                    </li>
                  );
                })}
            </ul>
            <Button
              variant="ghost"
              size="sm"
              className="mt-2 w-full justify-start text-muted-foreground"
              onClick={() =>
                setTablePreferences(TABLE, {
                  order: [],
                  hidden: DEFAULT_HIDDEN,
                  sizes: {},
                  pinned: [],
                })
              }
            >
              <RotateCcw aria-hidden /> Colonnes par défaut
            </Button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function RowMenu({
  run,
  link,
  onOpen,
  onFilterWorkflow,
}: {
  run: AdminRunsRunsItem;
  link: string;
  onOpen: () => void;
  onFilterWorkflow: () => void;
}) {
  // The highlighted item has a ring too: its background is hardly lighter than the popup.
  const item =
    "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:inset-ring-1 data-highlighted:inset-ring-ring [&_svg]:size-4 [&_svg]:text-muted-foreground";
  const copy = async (text: string, what: string) =>
    announce((await copyText(text)) ? `${what} copié` : "La copie a échoué");
  return (
    <Menu.Root>
      <Menu.Trigger
        render={
          <Button variant="ghost" size="icon-xs" aria-label={`Actions sur le run ${run.id}`} />
        }
        className="opacity-60 group-hover/row:opacity-100 focus-visible:opacity-100"
      >
        <Ellipsis aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="end" className="z-50">
          <Menu.Popup className="min-w-56 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-xl outline-none">
            <Menu.Item className={item} onClick={onOpen}>
              <ArrowDown aria-hidden className="-rotate-90" /> Ouvrir
            </Menu.Item>
            <Menu.LinkItem className={item} href={link} target="_blank" rel="noopener">
              <ExternalLink aria-hidden /> Ouvrir dans un nouvel onglet
            </Menu.LinkItem>
            <Menu.Item className={item} onClick={() => void copy(run.id, "Identifiant")}>
              <Copy aria-hidden /> Copier l'identifiant
            </Menu.Item>
            <Menu.Item
              className={item}
              onClick={() => void copy(new URL(link, location.href).href, "Lien")}
            >
              <Copy aria-hidden /> Copier le lien
            </Menu.Item>
            <Menu.Separator className="my-1 h-px bg-border" />
            <Menu.Item className={item} onClick={onFilterWorkflow}>
              <Filter aria-hidden /> Seulement {run.workflow}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
