const KEY = "nocode.tab";

/**
 * The id of this tab, which the drafts it saves carry (`savedBy`): another tab that opens the file
 * tells its own saves from those typed elsewhere, the soft lock of ADR 0019. Kept for the session
 * of the tab, so a reload is still this tab; a tab duplicated takes its id along, and reads as this
 * one until it makes its own.
 */
function tabId() {
  try {
    const kept = sessionStorage.getItem(KEY);
    if (kept) return kept;
    const made = crypto.randomUUID();
    sessionStorage.setItem(KEY, made);
    return made;
  } catch {
    // No storage (a private window that refuses it): an id for this page alone.
    return crypto.randomUUID();
  }
}

export const TAB_ID = tabId();
