// Where the focus goes when what had it goes away: never to the document, where a keyboard or a
// screen reader would start over from the top. Each move keeps the timing it was written with: a
// frame, for what the next render draws; a microtask, for what the same commit removes.

/** The heading of the page, which every page has. */
export function pageHeading() {
  return document.querySelector<HTMLElement>("main h1");
}

/**
 * After a control that goes away when used (a filter, a pill), once the next render is drawn.
 * `preventScroll` where the page must stay where it is: a scroll the router restored.
 */
export function focusPageHeading(options?: FocusOptions) {
  requestAnimationFrame(() => pageHeading()?.focus(options));
}

/** The row, or the card, of a run in the list. */
export function runElement(id: string) {
  return document.querySelector<HTMLElement>(`[data-run="${CSS.escape(id)}"]`);
}

/**
 * The run `id` of the list takes the focus once the next render is drawn, scrolled just into view
 * (the scroll padding keeps it out from under the sticky header); the heading of the page when the
 * run is no longer on it.
 */
export function focusRun(id: string) {
  requestAnimationFrame(() => {
    const element = runElement(id);
    if (!element) {
      pageHeading()?.focus();
      return;
    }
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: "nearest" });
  });
}

/**
 * Called as `removed` leaves the page, while it may still hold the focus (React detaches a ref
 * before it removes the node): the focus goes to `next()`, or to the heading of the page, once the
 * commit is done. Only when the focus fell to the document: what the new content focused stays.
 */
export function handOffFocus(removed: Element, next: () => HTMLElement | null | undefined) {
  if (!removed.contains(document.activeElement)) {
    return;
  }
  queueMicrotask(() => {
    if (document.activeElement !== null && document.activeElement !== document.body) {
      return;
    }
    (next() ?? pageHeading())?.focus();
  });
}
