import { i18n } from "#src/i18n/i18n";
import { announce } from "#src/lib/announce";

/**
 * Copies `text` and says whether it did, in the one live region: « Identifiant copié », or « La
 * copie a échoué ». Every copy goes through it: a button, a menu, a shortcut.
 */
export async function copyAndAnnounce(text: string, done?: string) {
  const copied = await copyText(text);
  announce(copied ? (done ?? i18n.t("common:copy.done")) : i18n.t("common:copy.failed"));
  return copied;
}

/**
 * Copies `text`. The Clipboard API needs a secure context: on plain http at an address other than
 * localhost (a server on the local network), the copy goes through a selected text area instead.
 */
export async function copyText(text: string) {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Refused (no permission, no focus): the old way may still work.
    }
  }
  // The selection takes the focus: it comes back where it was (a button, an item of a menu), never
  // left on the document once the text area is gone. Nothing of it is read or scrolled to.
  const before = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.tabIndex = -1;
  area.style.cssText = "position: fixed; top: 0; left: 0; opacity: 0; pointer-events: none";
  document.body.append(area);
  area.focus({ preventScroll: true });
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (before instanceof HTMLElement && before.isConnected) {
      before.focus({ preventScroll: true });
    }
  }
}
