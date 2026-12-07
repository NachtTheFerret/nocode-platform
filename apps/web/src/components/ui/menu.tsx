import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { cn } from "#src/lib/utils";

// The popups anchored to a control: their surface and their motion, in one place. Each comes in
// with a short fade and scale from its trigger (`--transform-origin`, set by the positioner), and
// goes faster. Opened from the keyboard or closed with Escape, Base UI marks it `data-instant`, and
// it changes at once. It keeps 8 px from the edges of the screen, and never gets wider than it.
// Their roots are not modal (`MenuRoot`, `PopoverRoot`): a modal one locks the scroll of the page,
// which hides its scroll bar and leaves a blank gutter where it was. A clear backdrop under the
// popup takes a click outside it instead, which only closes it: never a row of the list under it.
// The page still scrolls under it: the viewer scrolling it closes it, as it does a native select.

/** What a popup is drawn on: a menu, a popover, the code of an action at its row (P11). */
export const SURFACE =
  "max-w-[calc(100vw-1rem)] rounded-lg border bg-popover text-sm text-popover-foreground shadow-xl outline-none motion-popup origin-(--transform-origin)";

/**
 * An item of a menu. The highlighted one has a ring too: its background is hardly lighter than the
 * popup. 44 px tall on a touch screen. The highlight moves at once, never behind the arrows.
 */
export const menuItem =
  "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none pointer-coarse:min-h-11 data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:inset-ring-1 data-highlighted:inset-ring-ring";

/**
 * How long a scroll of the page counts as the viewer's after what they did to scroll it: enough
 * for the first frame of a smooth scroll.
 */
const VIEWER_SCROLL_MS = 500;

/** The keys that scroll the page, unless what has the focus takes them. */
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/** A field keeps the keys that scroll: they move its caret, or its choice. */
const FIELD = "input:not([type='checkbox']), textarea, select, [contenteditable]";

/** What keeps Space, as a press: a field, a control, an item. */
const CONTROL = `${FIELD}, input, button, a[href], summary, [role^='menuitem'], [role='option'], [role='checkbox'], [role='switch'], [role='radio'], [role='tab'], [role='button']`;

/**
 * Whether a key the popup let through scrolls the page: Firefox and WebKit scroll it from a popup,
 * where Chromium keeps the key to the popup.
 */
function scrollsThePage(event: KeyboardEvent) {
  const target = event.target instanceof Element ? event.target : null;
  return (
    !event.defaultPrevented &&
    SCROLL_KEYS.has(event.key) &&
    !target?.matches(event.key === " " ? CONTROL : FIELD)
  );
}

/**
 * What closes a popup once the viewer scrolls the page while it is open, as a native select: the
 * props of its root, its `onOpenChange` wrapped. Not modal, it follows its trigger: else it went
 * off the screen with it, still open behind its backdrop, and the next click, on a row say, only
 * closed it. A scroll the viewer makes, by the wheel, a finger, a key or the scroll bar of the page
 * (a press on it reaches the root, the backdrop covers the rest), and that alone: the page also
 * moves by itself, and the popup then stays, else the click aimed at it lands on a row. A live
 * list that gets shorter at the end of the page moves it up; the focus of the first item of a
 * popup at the top, under the `scroll-padding-top` of the page, moves it a few pixels. And only
 * the page: a scroll in the popup, or in a scroller of the page (the runs table, sideways), fires
 * on that element and never reaches `window`.
 */
function useClosedByPageScroll<
  Actions extends { close: () => void },
  Details extends { isCanceled: boolean },
>(onOpenChange?: (open: boolean, details: Details) => void, controlled?: boolean) {
  const actionsRef = useRef<Actions>(null);
  const [opened, setOpen] = useState(false);
  // Opened by its owner rather than by a trigger: as its owner says.
  const open = controlled ?? opened;
  useEffect(() => {
    if (!open) {
      return;
    }
    // What the viewer did since the popup opened: before, a scroll still on its way closes nothing.
    let scrolledAt = Number.NEGATIVE_INFINITY;
    let onScrollBar = false;
    const scrolling = () => {
      scrolledAt = performance.now();
    };
    const listening = new AbortController();
    const { signal } = listening;
    const quiet = { capture: true, passive: true, signal };
    window.addEventListener("wheel", scrolling, quiet);
    window.addEventListener("touchmove", scrolling, quiet);
    window.addEventListener(
      "pointerdown",
      (event) => {
        onScrollBar = event.target === document.documentElement;
      },
      quiet,
    );
    for (const type of ["pointerup", "pointercancel"]) {
      window.addEventListener(
        type,
        () => {
          if (onScrollBar) {
            onScrollBar = false;
            scrolling();
          }
        },
        quiet,
      );
    }
    // After the popup, as the key bubbles: a key it takes, it prevents.
    window.addEventListener(
      "keydown",
      (event) => {
        if (scrollsThePage(event)) {
          scrolling();
        }
      },
      { signal },
    );
    window.addEventListener(
      "scroll",
      () => {
        if (onScrollBar || performance.now() - scrolledAt < VIEWER_SCROLL_MS) {
          actionsRef.current?.close();
        }
      },
      { passive: true, signal },
    );
    return () => listening.abort();
  }, [open]);
  return {
    actionsRef,
    onOpenChange: (next: boolean, details: Details) => {
      onOpenChange?.(next, details);
      if (!details.isCanceled) {
        setOpen(next);
      }
    },
  };
}

/** What `MenuRoot` and `PopoverRoot` set themselves: never modal, opened by a trigger alone. */
type Managed = "modal" | "actionsRef" | "open" | "defaultOpen";

/** A `Menu.Root` that is not modal, and closes as the viewer scrolls the page. */
export function MenuRoot<Payload>({
  onOpenChange,
  ...props
}: Omit<Menu.Root.Props<Payload>, Managed>) {
  const closing = useClosedByPageScroll<Menu.Root.Actions, Menu.Root.ChangeEventDetails>(
    onOpenChange,
  );
  return <Menu.Root {...props} modal={false} {...closing} />;
}

/**
 * A `Popover.Root` that is not modal, and closes as the viewer scrolls the page. Opened by a
 * trigger, or by its owner (`open`), anchored then to what its popup names.
 */
export function PopoverRoot<Payload>({
  onOpenChange,
  open,
  ...props
}: Omit<Popover.Root.Props<Payload>, Exclude<Managed, "open">>) {
  const closing = useClosedByPageScroll<Popover.Root.Actions, Popover.Root.ChangeEventDetails>(
    onOpenChange,
    open,
  );
  return (
    <Popover.Root {...props} {...(open === undefined ? {} : { open })} modal={false} {...closing} />
  );
}

interface Placement {
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
  children: ReactNode;
}

/** Under a popup, over the page: what a click outside the popup lands on. */
const BACKDROP = "fixed inset-0 z-50";

/**
 * The popup of a `MenuRoot`, after its trigger. Closed, it gives the focus back to its trigger,
 * or to what `finalFocus` says: the field an item wrote in, say.
 */
export function MenuPopup({
  align = "start",
  sideOffset = 6,
  className,
  finalFocus,
  children,
}: Placement & { finalFocus?: Menu.Popup.Props["finalFocus"] }) {
  return (
    <Menu.Portal>
      <Menu.Backdrop className={BACKDROP} />
      <Menu.Positioner sideOffset={sideOffset} align={align} collisionPadding={8} className="z-50">
        <Menu.Popup finalFocus={finalFocus} className={cn(SURFACE, "p-1", className)}>
          {children}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}

/**
 * The popup of a `PopoverRoot`, after its trigger, or after `anchor` when its owner opens it; the
 * focus goes into it, or to `initialFocus`, and back to its trigger, or to `finalFocus`.
 */
export function PopoverPopup({
  align = "start",
  sideOffset = 6,
  className,
  anchor,
  initialFocus,
  finalFocus,
  label,
  children,
}: Placement & {
  anchor?: Popover.Positioner.Props["anchor"];
  initialFocus?: Popover.Popup.Props["initialFocus"];
  finalFocus?: Popover.Popup.Props["finalFocus"];
  /** Its name, for a popup with no title. */
  label?: string;
}) {
  return (
    <Popover.Portal>
      <Popover.Backdrop className={BACKDROP} />
      <Popover.Positioner
        sideOffset={sideOffset}
        align={align}
        collisionPadding={8}
        className="z-50"
        {...(anchor === undefined ? {} : { anchor })}
      >
        <Popover.Popup
          aria-label={label}
          className={cn(SURFACE, "p-2", className)}
          {...(initialFocus === undefined ? {} : { initialFocus })}
          {...(finalFocus === undefined ? {} : { finalFocus })}
        >
          {children}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}
