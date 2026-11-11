// One polite live region for what an action did, the same for every copy: from a button, a menu or
// a shortcut. It is also a notice at the bottom of the screen, for a moment: a copy from a menu or
// a key has no button of its own to show it.

const SHOWN_MS = 1800;

let region: HTMLElement | null = null;
let hide: ReturnType<typeof setTimeout> | undefined;
let empty: ReturnType<typeof setTimeout> | undefined;

function regionOf() {
  if (!region || !region.isConnected) {
    region = document.createElement("div");
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    // Transitions, not animations: a second notice during the fade of the first reverses it.
    region.className =
      "pointer-events-none fixed bottom-[max(1rem,var(--safe-bottom))] left-1/2 z-60 max-w-[calc(100vw-2rem)] -translate-x-1/2 truncate rounded-full border bg-popover px-3 py-1.5 text-sm text-popover-foreground shadow-lg transition-[opacity,translate] duration-base ease-enter data-hidden:translate-y-(--motion-shift) data-hidden:opacity-0 data-hidden:duration-fast data-hidden:ease-exit";
    region.dataset.hidden = "";
    document.body.append(region);
  }
  return region;
}

/**
 * Puts the region in the page, empty, long before its first notice: a screen reader may not read a
 * live region added just before its text changes (VoiceOver drops it). The root layout calls it.
 */
export function prepareAnnouncements() {
  regionOf();
}

/** Says `text` to a screen reader, once, without moving the focus, and shows it a moment. */
export function announce(text: string) {
  const target = regionOf();
  clearTimeout(hide);
  clearTimeout(empty);
  // Emptied first: the same text twice is read twice.
  target.textContent = "";
  requestAnimationFrame(() => {
    target.textContent = text;
    delete target.dataset.hidden;
    hide = setTimeout(() => {
      target.dataset.hidden = "";
      // Emptied once faded out: a screen reader that lists the page does not find it again.
      empty = setTimeout(() => {
        target.textContent = "";
      }, 200);
    }, SHOWN_MS);
  });
}
