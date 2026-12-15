import { Menu } from "@base-ui/react/menu";
import { Link } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CodeXml,
  Ellipsis,
  EyeOff,
  Filter,
} from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { IconButton } from "#src/components/ui/icon-button";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import type { projectEditorLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

type SortOrder = "asc" | "desc";

/**
 * The menu of a column of the rows (F-base-de-donnees): sort by it either way, filter on it, hide
 * it, move it among the columns shown, and open it in the editor, where the schema changes.
 */
export function ColumnMenu({
  name,
  sorted,
  onSort,
  onFilter,
  onHide,
  moves,
  onMove,
  editor,
}: {
  name: string;
  /** How the rows are sorted by this column, if they are. */
  sorted: SortOrder | undefined;
  onSort: (order: SortOrder) => void;
  /** Opens the filters on this column, anchored to the button of its menu. */
  onFilter: (from: HTMLElement) => void;
  onHide: () => void;
  /** Whether a column shown is there to take its place, each way. */
  moves: { left: boolean; right: boolean };
  onMove: (by: -1 | 1) => void;
  /** Its table's file in the editor, at its line. */
  editor: ReturnType<typeof projectEditorLink>;
}) {
  const { t } = useTranslation("database");
  const trigger = useRef<HTMLButtonElement>(null);
  // « Filtrer sur cette colonne » gives the focus to the filters: the menu does not take it back.
  const away = useRef(false);
  const item = cn(
    menuItem,
    "data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:text-muted-foreground",
  );
  return (
    <MenuRoot
      onOpenChange={(open) => {
        if (open) {
          away.current = false;
        }
      }}
    >
      <Menu.Trigger
        ref={trigger}
        render={
          <IconButton
            size="icon-xs"
            label={t("column.actionsOf", { name })}
            title={t("column.actions")}
          />
        }
        className="shrink-0 text-muted-foreground"
      >
        <Ellipsis aria-hidden />
      </Menu.Trigger>
      {/* Within the room the screen leaves: a phone held sideways has less than its height. */}
      <MenuPopup
        align="end"
        sideOffset={4}
        // Hidden, its column has no button left: the focus goes where Base UI puts it.
        finalFocus={() => !away.current && (trigger.current?.isConnected ?? false)}
        className="max-h-(--available-height) min-w-64 overflow-y-auto overscroll-contain"
      >
        <Menu.RadioGroup value={sorted ?? null} onValueChange={(value: SortOrder) => onSort(value)}>
          <Menu.RadioItem value="asc" closeOnClick className={item}>
            <ArrowUp aria-hidden /> {t("column.ascending")}
            <Menu.RadioItemIndicator className="ml-auto">
              <Check aria-hidden />
            </Menu.RadioItemIndicator>
          </Menu.RadioItem>
          <Menu.RadioItem value="desc" closeOnClick className={item}>
            <ArrowDown aria-hidden /> {t("column.descending")}
            <Menu.RadioItemIndicator className="ml-auto">
              <Check aria-hidden />
            </Menu.RadioItemIndicator>
          </Menu.RadioItem>
        </Menu.RadioGroup>
        <Menu.Item
          className={item}
          onClick={() => {
            away.current = true;
            onFilter(trigger.current!);
          }}
        >
          <Filter aria-hidden /> {t("column.filter")}
        </Menu.Item>
        <Menu.Separator className="my-1 h-px bg-border" />
        <Menu.Item className={item} onClick={onHide}>
          <EyeOff aria-hidden /> {t("column.hide")}
        </Menu.Item>
        <Menu.Item className={item} disabled={!moves.left} onClick={() => onMove(-1)}>
          <ArrowLeft aria-hidden /> {t("column.left")}
        </Menu.Item>
        <Menu.Item className={item} disabled={!moves.right} onClick={() => onMove(1)}>
          <ArrowRight aria-hidden /> {t("column.right")}
        </Menu.Item>
        <Menu.Separator className="my-1 h-px bg-border" />
        <Menu.LinkItem className={item} render={<Link {...editor} />}>
          <CodeXml aria-hidden /> {t("column.edit")}
        </Menu.LinkItem>
      </MenuPopup>
    </MenuRoot>
  );
}
