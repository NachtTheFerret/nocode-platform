import { useEffect, useLayoutEffect, useRef } from "react";

import { getPreferences } from "#src/lib/preferences";

// One keymap for the whole app, written once: the shortcuts sheet lists it, and every page binds
// its keys through `useShortcut`. A single key (j, g r) never fires while typing in a field, and
// the viewer can turn them all off (WCAG 2.1.4); a key with Ctrl or ⌘ always works.

export interface Shortcut {
  /** `mod+k`, `?`, `j`, `g r`: a sequence is two keys within a second. */
  keys: string;
  label: string;
}

export const KEYMAP = {
  palette: {
    keys: "mod+k",
    label: "Ouvrir la palette : aller à un projet, un environnement, un run",
  },
  shortcuts: { keys: "?", label: "Afficher les raccourcis" },
  sidebar: {
    keys: "mod+b",
    label: "Replier ou déplier la barre latérale ; sur un écran étroit, ouvrir la navigation",
  },
  home: { keys: "g h", label: "Aller à l'accueil" },
  overview: { keys: "g o", label: "Aller au tableau de bord de l'environnement" },
  flux: { keys: "g f", label: "Aller au flux de l'environnement" },
  workflows: { keys: "g w", label: "Aller aux workflows de l'environnement" },
  runs: { keys: "g r", label: "Aller aux runs de l'environnement" },
  settings: { keys: "g s", label: "Aller aux réglages" },
  next: { keys: "j", label: "Run suivant de la liste" },
  previous: { keys: "k", label: "Run précédent de la liste" },
  open: { keys: "enter", label: "Ouvrir le run choisi en pleine page" },
  close: { keys: "escape", label: "Fermer le panneau du run" },
  copy: { keys: "c", label: "Copier l'identifiant du run choisi" },
  newer: { keys: "[", label: "Page de runs plus récents" },
  older: { keys: "]", label: "Page de runs plus anciens" },
  refresh: { keys: "r", label: "Relire maintenant" },
  // The editor's: CodeMirror binds those of the code (F-raccourcis), the pane Ctrl S.
  save: { keys: "mod+s", label: "Enregistrer le brouillon tout de suite" },
  find: { keys: "mod+f", label: "Chercher dans le fichier" },
  searchFiles: { keys: "mod+shift+f", label: "Chercher dans les fichiers de la branche" },
  explorer: { keys: "mod+shift+e", label: "Revenir à l'explorateur des fichiers" },
  format: { keys: "shift+alt+f", label: "Formater le fichier" },
  comment: { keys: "mod+/", label: "Commenter ou décommenter les lignes" },
  definition: { keys: "f12", label: "Aller à la définition (ou Ctrl et un clic sur le nom)" },
  references: { keys: "shift+f12", label: "Trouver les références" },
  rename: { keys: "f2", label: "Renommer le symbole" },
  cut: { keys: "mod+x", label: "Couper" },
  copyCode: { keys: "mod+c", label: "Copier" },
  paste: { keys: "mod+v", label: "Coller" },
} satisfies Record<string, Shortcut>;

export const KEYMAP_GROUPS: { title: string; keys: (keyof typeof KEYMAP)[] }[] = [
  {
    title: "Partout",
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
    title: "Liste des runs",
    keys: ["next", "previous", "open", "close", "copy", "newer", "older", "refresh"],
  },
  {
    title: "Éditeur",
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
  ["shift", { label: "Maj", aria: "Shift" }],
  ["alt", isMac ? { label: "⌥", aria: "Alt" } : { label: "Alt", aria: "Alt" }],
  ["enter", { label: "Entrée", aria: "Enter" }],
  ["escape", { label: "Échap", aria: "Escape" }],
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
    .join(" puis ");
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
