import { Popover } from "@base-ui/react/popover";
import type { ReactTable, RowData } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, Columns3, Pin, PinOff, RotateCcw } from "lucide-react";

import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import type { ColumnPreferences } from "#src/lib/preferences";
import type { layoutFeatures } from "#src/lib/table-layout";

/**
 * The columns of a table its viewer arranges, in a popover: shown or hidden, moved up or down among
 * those of their kind, pinned to the left or not, and back to the layout of the table.
 */
export function ColumnsPanel<TData extends RowData>({
  table,
  save,
  reset,
}: {
  table: ReactTable<typeof layoutFeatures, TData>;
  save: (change: Partial<ColumnPreferences>) => void;
  reset: () => void;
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
    // As the menus: a click outside it only closes it (on the backdrop of `PopoverPopup`), and never
    // opens the row under it; the page keeps its scroll bar, and a scroll of the page closes it.
    <PopoverRoot>
      <Popover.Trigger
        render={
          <IconButton
            size="icon-sm"
            label="Colonnes : afficher, masquer, ordonner, épingler"
            title="Colonnes"
          />
        }
      >
        <Columns3 aria-hidden />
      </Popover.Trigger>
      {/* Within the room the screen leaves: a phone held sideways has less than its height. */}
      <PopoverPopup
        align="end"
        className="max-h-(--available-height) w-80 overflow-y-auto overscroll-contain"
      >
        <Popover.Title className="px-2 pt-1 pb-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">
          Colonnes
        </Popover.Title>
        <ul className="space-y-0.5">
          {[...pinned, ...free]
            .flatMap((id) => columns.get(id) ?? [])
            .map((column) => {
              const label = column.columnDef.meta?.label ?? column.id;
              const isPinned = column.getIsPinned() === "start";
              const group = isPinned ? pinned : free;
              const index = group.indexOf(column.id);
              return (
                <li
                  key={column.id}
                  className="flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-muted/50"
                >
                  <label className="flex min-h-[max(1.5rem,24px)] min-w-0 flex-1 cursor-pointer items-center gap-2 px-1 pointer-coarse:min-h-11">
                    <input
                      type="checkbox"
                      checked={column.getIsVisible()}
                      onChange={(event) => column.toggleVisibility(event.target.checked)}
                      className="size-4 shrink-0 accent-primary pointer-coarse:size-5"
                    />
                    <span className="truncate">{label}</span>
                  </label>
                  {/* At the end of its kind, an arrow says it goes no further, and keeps the focus
                      and the keys (Escape): `aria-disabled` only, not a disabled button. */}
                  <IconButton
                    label={`Monter ${label}`}
                    aria-disabled={index <= 0 || undefined}
                    onClick={() => move(column.id, -1)}
                  >
                    <ArrowUp aria-hidden />
                  </IconButton>
                  <IconButton
                    label={`Descendre ${label}`}
                    aria-disabled={index === group.length - 1 || undefined}
                    onClick={() => move(column.id, 1)}
                  >
                    <ArrowDown aria-hidden />
                  </IconButton>
                  <IconButton
                    label={isPinned ? `Désépingler ${label}` : `Épingler ${label} à gauche`}
                    aria-pressed={isPinned}
                    onClick={() => column.pin(isPinned ? false : "start")}
                  >
                    {isPinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
                  </IconButton>
                </li>
              );
            })}
        </ul>
        <Button
          variant="ghost"
          size="sm"
          className="mt-2 w-full justify-start text-muted-foreground"
          onClick={reset}
        >
          <RotateCcw aria-hidden /> Colonnes par défaut
        </Button>
      </PopoverPopup>
    </PopoverRoot>
  );
}
