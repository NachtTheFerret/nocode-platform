import { Menu } from "@base-ui/react/menu";
import { ArrowRight, Copy, Ellipsis, ExternalLink, Filter } from "lucide-react";
import { useState } from "react";

import type { AdminRunsRunsItem } from "#src/api/generated/api.schemas";
import { IconButton } from "#src/components/ui/icon-button";
import { MenuPopup, menuItem } from "#src/components/ui/menu";
import { copyAndAnnounce } from "#src/lib/clipboard";
import { cn } from "#src/lib/utils";

// One menu for every run of a list: each row holds only its button, which opens the menu with its
// run. What the menu needs of a run (its link) is worked out as it opens, not for each row at each
// read. Its popup is not a child of a row: no key or click in it reaches the row.

export type RowMenuHandle = Menu.Handle<AdminRunsRunsItem>;

/** The menu of a list, for its buttons and its popup. */
export function useRowMenu(): RowMenuHandle {
  const [handle] = useState(() => Menu.createHandle<AdminRunsRunsItem>());
  return handle;
}

/** The « ⋯ » of a run: faint until its row is pointed at, or it has the focus, or it is open. */
export function RowMenuTrigger({
  menu,
  run,
  tabIndex,
  size = "icon-xs",
  className,
}: {
  menu: RowMenuHandle;
  run: AdminRunsRunsItem;
  tabIndex?: number;
  size?: "icon-xs" | "icon-sm";
  className?: string;
}) {
  return (
    <Menu.Trigger
      handle={menu}
      payload={run}
      render={
        <IconButton
          size={size}
          label={`Actions sur le run ${run.id}`}
          title="Actions sur ce run"
          tabIndex={tabIndex}
        />
      }
      // Lit with its row at once, as the row is (no fade trails behind a pointer that sweeps the
      // list); its own hover colour still fades, as on any button.
      className={cn(
        "opacity-60 transition-[color,background-color,border-color] group-hover/row:opacity-100 hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100",
        className,
      )}
    >
      <Ellipsis aria-hidden />
    </Menu.Trigger>
  );
}

export function RowMenu({
  menu,
  linkOf,
  onOpen,
  onFilterWorkflow,
}: {
  menu: RowMenuHandle;
  linkOf: (id: string) => string;
  onOpen: (id: string) => void;
  onFilterWorkflow: (workflow: string) => void;
}) {
  const item = cn(menuItem, "[&_svg]:size-4 [&_svg]:text-muted-foreground");
  return (
    <Menu.Root handle={menu} modal={false}>
      {({ payload: run }) => {
        if (!run) {
          return null;
        }
        const link = linkOf(run.id);
        // Within the room the screen leaves: a phone held sideways has less than its height.
        return (
          <MenuPopup
            align="end"
            sideOffset={4}
            className="max-h-(--available-height) min-w-56 overflow-y-auto overscroll-contain"
          >
            <Menu.Item className={item} onClick={() => onOpen(run.id)}>
              <ArrowRight aria-hidden /> Ouvrir
            </Menu.Item>
            <Menu.LinkItem className={item} href={link} target="_blank" rel="noopener">
              <ExternalLink aria-hidden /> Ouvrir dans un nouvel onglet
            </Menu.LinkItem>
            <Menu.Item
              className={item}
              onClick={() => void copyAndAnnounce(run.id, "Identifiant copié")}
            >
              <Copy aria-hidden /> Copier l'identifiant
            </Menu.Item>
            <Menu.Item
              className={item}
              onClick={() => void copyAndAnnounce(new URL(link, location.href).href, "Lien copié")}
            >
              <Copy aria-hidden /> Copier le lien
            </Menu.Item>
            <Menu.Separator className="my-1 h-px bg-border" />
            <Menu.Item className={item} onClick={() => onFilterWorkflow(run.workflow)}>
              <Filter aria-hidden />
              <span title={`Seulement ${run.workflow}`} className="min-w-0 truncate">
                Seulement {run.workflow}
              </span>
            </Menu.Item>
          </MenuPopup>
        );
      }}
    </Menu.Root>
  );
}
