import { useEffect, useLayoutEffect, useRef } from "react";

import { i18n } from "#src/i18n/i18n";
import { getPreferences } from "#src/lib/preferences";

// One keymap for the whole app, written once: the shortcuts sheet lists it, and every page binds
// its keys through `useShortcut`. A single key (j, g r) never fires while typing in a field, and
// the viewer can turn them all off (WCAG 2.1.4); a key with Ctrl or ⌘ always works.

export interface Shortcut {
  /** `mod+k`, `?`, `j`, `g r`: a sequence is two keys within a second. */
  keys: string;
}

/** What each does is said in shell.json, `shortcuts.names`, by the same name. */
export const KEYMAP = {
  palette: { keys: "mod+k" },
  shortcuts: { keys: "?" },
  sidebar: { keys: "mod+b" },
  home: { keys: "g h" },
  overview: { keys: "g o" },
  flux: { keys: "g f" },
  workflows: { keys: "g w" },
  runs: { keys: "g r" },
  settings: { keys: "g s" },
  next: { keys: "j" },
  previous: { keys: "k" },
  open: { keys: "enter" },
  close: { keys: "escape" },
  copy: { keys: "c" },
  newer: { keys: "[" },
  older: { keys: "]" },
  refresh: { keys: "r" },
  // The editor's: CodeMirror binds those of the code (F-raccourcis), the pane Ctrl S.
  save: { keys: "mod+s" },
  find: { keys: "mod+f" },
  searchFiles: { keys: "mod+shift+f" },
  explorer: { keys: "mod+shift+e" },
  format: { keys: "shift+alt+f" },
  comment: { keys: "mod+/" },
  definition: { keys: "f12" },
  references: { keys: "shift+f12" },
  rename: { keys: "f2" },
  cut: { keys: "mod+x" },
  copyCode: { keys: "mod+c" },
  paste: { keys: "mod+v" },
} satisfies Record<string, Shortcut>;

export const KEYMAP_GROUPS: {
  name: "everywhere" | "runs" | "editor";
  keys: (keyof typeof KEYMAP)[];
}[] = [
  {
    name: "everywhere",
    keys: [
      "palette",
      "shortcuts",
      "sidebar",
      "home",
      "overview",
      "flux",
      "workflows",
      "runs",
      "settings",
    ],
  },
  {
    name: "runs",
    keys: ["next", "previous", "open", "close", "copy", "newer", "older", "refresh"],
  },
  {
    name: "editor",
    keys: [
      "save",
      "find",
      "searchFiles",
      "explorer",
      "format",
      "comment",
      "definition",
      "references",
      "rename",
    ],
  },
];

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The keys of the keymap that have a name: how it reads (`label`), and `aria-keyshortcuts`. */
const KEY_NAMES = new Map<string, { label: string; aria: string }>([
  ["mod", isMac ? { label: "⌘", aria: "Meta" } : { label: "Ctrl", aria: "Control" }],
  [
    "shift",
    {
      get label() {
        return i18n.t("shell:keys.shift");
      },
      aria: "Shift",
    },
  ],
  ["alt", isMac ? { label: "⌥", aria: "Alt" } : { label: "Alt", aria: "Alt" }],
  [
    "enter",
    {
      get label() {
        return i18n.t("shell:keys.enter");
      },
      aria: "Enter",
    },
  ],
  [
    "escape",
    {
      get label() {
        return i18n.t("shell:keys.escape");
      },
      aria: "Escape",
    },
  ],
]);

/** How a key reads on this machine: « Ctrl K » or « ⌘ K ». */
export function keyLabel(keys: string) {
  return keys
    .split(" ")
    .map((chord) =>
      chord
        .split("+")
        .map(
          (key) =>
            KEY_NAMES.get(key)?.label ??
            (key.length === 1 || /^f\d+$/.test(key) ? key.toUpperCase() : key),
        )
        .join(" "),
    )
    .join(` ${i18n.t("shell:shortcuts.then")} `);
}

/**
 * The key of a shortcut as `aria-keyshortcuts` writes it (« Control+K », « R »), for a screen
 * reader; undefined for a sequence (« g r »), which the attribute cannot say.
 */
export function ariaKeyShortcuts(keys: string) {
  if (keys.includes(" ")) {
    return undefined;
  }
  return keys
    .split("+")
    .map((key) => KEY_NAMES.get(key)?.aria ?? key.toUpperCase())
    .join("+");
}

function typing(target: EventTarget | null) {
  // A key sent to the window or the document is not typed in anything.
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
    target.closest('[role="dialog"], [role="listbox"], [role="menu"], .cm-editor') !== null
  );
}

interface Binding {
  chords: string[];
  handler: (event: KeyboardEvent) => void;
}

const bindings = new Set<Binding>();
let pending: { chord: string; until: number } | null = null;

/**
 * AltGr is Ctrl and Alt on Windows: `[` and `]` of a French keyboard come with both. On a Mac,
 * Option types them (Option Shift 5), and the browser says Alt alone. Such a key is the character
 * it types, not a shortcut with Ctrl or Alt. The platform is read at each key, which a test
 * stands in for.
 */
function altGraph(event: KeyboardEvent) {
  return (
    event.getModifierState?.("AltGraph") ||
    (event.ctrlKey && event.altKey) ||
    (/Mac|iPhone|iPad/.test(navigator.platform) &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.key.length === 1)
  );
}

/**
 * The chord of a key: with Ctrl or ⌘, Maj too (`mod+shift+f`, Chercher dans les fichiers, apart
 * from `mod+f`). A key with Maj alone is the character it types (`?`).
 */
function chordOf(event: KeyboardEvent) {
  const key = event.key === " " ? "space" : event.key.toLowerCase();
  if (!(event.ctrlKey || event.metaKey) || altGraph(event)) return key;
  return event.shiftKey ? `mod+shift+${key}` : `mod+${key}`;
}

/** Enter and Space belong to the button, link or row that has the focus. */
function activates(chord: string, target: EventTarget | null) {
  return (
    (chord === "enter" || chord === "space") &&
    target instanceof HTMLElement &&
    target.closest(
      'button, a[href], summary, select, [role="button"], [role="row"], [role="option"]',
    ) !== null
  );
}

/**
 * A button disabled while it works keeps the focus (Base UI's `focusableWhenDisabled`), and cancels
 * every key but Tab so that none of them presses it: that cancel is not an answer to the key.
 */
function cancelledByDisabled(event: KeyboardEvent) {
  return (
    event.target instanceof HTMLElement && event.target.matches('button[aria-disabled="true"]')
  );
}

function onKeyDown(event: KeyboardEvent) {
  if (
    // Chrome sends a keydown with no key when it fills a field in: an Event, not a KeyboardEvent.
    typeof event.key !== "string" ||
    (event.defaultPrevented && !cancelledByDisabled(event)) ||
    (event.altKey && !altGraph(event))
  ) {
    return;
  }
  const chord = chordOf(event);
  if (activates(chord, event.target)) {
    return;
  }
  const withModifier = chord.startsWith("mod+");
  if (!withModifier && (typing(event.target) || !getPreferences().shortcuts)) {
    // Escape still closes what a key opened, from a field too.
    if (chord !== "escape") {
      return;
    }
  }
  const now = Date.now();
  const sequence = pending && pending.until > now ? [pending.chord, chord] : null;
  // A sequence started goes first: « g r » is not « r », whichever was bound last. Then the
  // latest binding of a single key.
  const newest = [...bindings].reverse();
  const single = (wanted: string) =>
    newest.find(({ chords }) => chords.length === 1 && chords[0] === wanted);
  // A key with Ctrl and Maj that has no binding of its own is the one without Maj, as before
  // Maj counted: Ctrl Maj K still opens the palette.
  const binding =
    (sequence &&
      newest.find(
        ({ chords }) =>
          chords.length === 2 && chords[0] === sequence[0] && chords[1] === sequence[1],
      )) ??
    single(chord) ??
    (chord.startsWith("mod+shift+") ? single(chord.replace("mod+shift+", "mod+")) : undefined);
  if (binding) {
    pending = null;
    event.preventDefault();
    binding.handler(event);
    return;
  }
  const starts = [...bindings].some(
    (binding) => binding.chords.length === 2 && binding.chords[0] === chord,
  );
  pending = starts ? { chord, until: now + 1000 } : null;
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", onKeyDown);
}

/** Binds a shortcut of the keymap while the component is mounted, the latest binding first. */
export function useShortcut(
  shortcut: Shortcut,
  handler: (event: KeyboardEvent) => void,
  enabled = true,
) {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const binding: Binding = {
      chords: shortcut.keys.split(" "),
      handler: (event) => latest.current(event),
    };
    bindings.add(binding);
    return () => {
      bindings.delete(binding);
    };
  }, [shortcut.keys, enabled]);
}
