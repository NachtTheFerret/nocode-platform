// One polite live region for what an action did without a control of its own to say it: a copy
// from a shortcut or a menu, for example.

let region: HTMLElement | null = null;

/** Says `text` to a screen reader, once, without moving the focus. */
export function announce(text: string) {
  if (!region || !region.isConnected) {
    region = document.createElement("div");
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    region.className = "sr-only";
    document.body.append(region);
  }
  const target = region;
  // Emptied first: the same text twice is read twice.
  target.textContent = "";
  requestAnimationFrame(() => {
    target.textContent = text;
  });
}
