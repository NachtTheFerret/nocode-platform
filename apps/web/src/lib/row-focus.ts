import type { KeyboardEvent, MouseEvent } from "react";

import { handOffFocus } from "#src/lib/focus";

// The focus in a list of rows (the rows of a table, the cards of a list), each of which holds a
// focusable element marked `data-run`, or is one.

/**
 * An event from a control inside a row (its menu, a link) belongs to that control, not to the row.
 * So does one from outside the row that React brings through a portal.
 */
export function fromControl(event: KeyboardEvent | MouseEvent) {
  const target = event.target as HTMLElement;
  return (
    target !== event.currentTarget &&
    (!(event.currentTarget as HTMLElement).contains(target) ||
      target.closest('button, a[href], [role="menuitem"]') !== null)
  );
}

/** The element of `item` that takes the focus: itself, or what it holds. */
function focusableOf(item: Element | undefined) {
  if (!(item instanceof HTMLElement)) {
    return undefined;
  }
  return item.matches("[data-run]")
    ? item
    : (item.querySelector<HTMLElement>("[data-run]") ?? undefined);
}

/**
 * The ref of an item of a list. An item that leaves the page with the focus in it (a live read, a
 * run gone from its filter) hands it to the item now in its place, or to the heading of the page:
 * never to the document.
 */
export function keepFocus(item: HTMLElement | null) {
  if (item === null) {
    return undefined;
  }
  const list = item.parentElement;
  // React detaches the ref before it removes the item: the focus is still in it.
  return () => {
    if (!list) {
      return;
    }
    const index = [...list.children].indexOf(item);
    handOffFocus(item, () => {
      if (!list.isConnected) {
        return undefined;
      }
      const items = [...list.children].filter((child) => child !== item);
      return focusableOf(items[Math.min(index, items.length - 1)]);
    });
  };
}
