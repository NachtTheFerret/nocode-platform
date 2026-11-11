import { Drawer } from "@base-ui/react/drawer";

import { pageHeading } from "#src/lib/focus";

// The navigation below `lg`: a drawer, opened from the button of every page header (a detached
// trigger, which needs no context) or with Ctrl B. Where the focus goes once it is gone depends on
// why it went: back on its button, on the heading of the page it opened, or nowhere when a dialog
// opened from it takes the focus itself.

export const navigation = Drawer.createHandle();

/**
 * The button of the header that opens it (`data-navigation-trigger`), where the focus of a dialog
 * opened from it comes back to.
 */
export function navigationTrigger() {
  return document.querySelector<HTMLElement>("[data-navigation-trigger]");
}

type Then = "button" | "heading" | "none";

let after: { focus: Then; next?: () => void } = { focus: "button" };

/** Called as it opens, however it was opened: a close that never happened leaves nothing. */
export function navigationOpened() {
  after = { focus: "button" };
}

/** Closes it, the focus then on its button, or on the heading of the page. */
export function closeNavigation(focus: Exclude<Then, "none"> = "button") {
  if (!navigation.isOpen) {
    return;
  }
  after = { focus };
  navigation.close();
}

/**
 * Closes it, then calls `next` once it is gone: a dialog opened from it (the palette) would
 * otherwise open under its focus trap, and lose its focus to it as it unmounts.
 */
export function closeNavigationThen(next: () => void) {
  if (!navigation.isOpen) {
    next();
    return;
  }
  after = { focus: "none", next };
  navigation.close();
}

export function toggleNavigation() {
  if (navigation.isOpen) {
    closeNavigation();
  } else {
    navigation.open(null);
  }
}

/** The `finalFocus` of its popup. */
export function navigationFinalFocus() {
  if (after.focus === "none") {
    return false;
  }
  // `true`: its button, or what had the focus when Ctrl B opened it.
  return after.focus === "heading" ? (pageHeading() ?? true) : true;
}

/**
 * Its `onOpenChangeComplete(false)`: once it is gone. Where the focus goes stays as it was until
 * it opens again: Base UI may ask for it after this.
 */
export function navigationClosed() {
  const { next } = after;
  after = { focus: after.focus };
  next?.();
}
