import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

// The popups anchored to a control: their surface and their motion, in one place. Each comes in
// with a short fade and scale from its trigger (`--transform-origin`, set by the positioner), and
// goes faster. Opened from the keyboard or closed with Escape, Base UI marks it `data-instant`, and
// it changes at once. It keeps 8 px from the edges of the screen, and never gets wider than it.

const SURFACE =
  "max-w-[calc(100vw-1rem)] rounded-lg border bg-popover text-sm text-popover-foreground shadow-xl outline-none motion-popup origin-(--transform-origin)";

/**
 * An item of a menu. The highlighted one has a ring too: its background is hardly lighter than the
 * popup. 44 px tall on a touch screen. The highlight moves at once, never behind the arrows.
 */
export const menuItem =
  "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none pointer-coarse:min-h-11 data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:inset-ring-1 data-highlighted:inset-ring-ring";

interface Placement {
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
  children: ReactNode;
}

/** The popup of a `Menu.Root`, after its trigger. */
export function MenuPopup({ align = "start", sideOffset = 6, className, children }: Placement) {
  return (
    <Menu.Portal>
      <Menu.Positioner sideOffset={sideOffset} align={align} collisionPadding={8} className="z-50">
        <Menu.Popup className={cn(SURFACE, "p-1", className)}>{children}</Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}

/** The popup of a `Popover.Root`, after its trigger. */
export function PopoverPopup({ align = "start", sideOffset = 6, className, children }: Placement) {
  return (
    <Popover.Portal>
      <Popover.Positioner
        sideOffset={sideOffset}
        align={align}
        collisionPadding={8}
        className="z-50"
      >
        <Popover.Popup className={cn(SURFACE, "p-2", className)}>{children}</Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}
