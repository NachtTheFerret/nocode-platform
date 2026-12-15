import { useSyncExternalStore } from "react";
import { z } from "zod";

import { DEFAULT_LANGUAGE, LANGUAGE_CODES } from "#src/i18n/languages";

// What each viewer sets for themselves, kept in this browser: the theme, the density, how dates
// and durations read, the live refresh, the shortcuts, the columns of the tables, the width of the
// drawers. A field that does not read (an older version, a hand edit) falls back to its default
// alone.

export const PREFERENCES_KEY = "nocode.preferences";

/** How many files the home of the editor lists as opened last, for each project. */
export const RECENT_FILES = 6;

const columnsSchema = z.object({
  /** Their order, by id; a column missing from it comes after, in its default place. */
  order: z.array(z.string()).catch([]),
  hidden: z.array(z.string()).catch([]),
  /** Widths in pixels, by id: a width that does not read is dropped alone. */
  sizes: z
    .record(z.string(), z.unknown())
    .transform((sizes) =>
      Object.fromEntries(
        Object.entries(sizes).filter(
          (entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0,
        ),
      ),
    )
    .catch({}),
  /** Pinned to the left, by id. */
  pinned: z.array(z.string()).catch([]),
});
export type ColumnPreferences = z.infer<typeof columnsSchema>;

/** The layout of a table the viewer has not arranged: its columns as the table gives them. */
const NO_LAYOUT: ColumnPreferences = columnsSchema.parse({});

export const preferencesSchema = z.object({
  language: z.enum(LANGUAGE_CODES).catch(DEFAULT_LANGUAGE),
  theme: z.enum(["dark", "light", "system"]).catch("dark"),
  density: z.enum(["compact", "comfort"]).catch("compact"),
  textSize: z.enum(["small", "medium", "large"]).catch("medium"),
  dates: z.enum(["relative", "absolute"]).catch("relative"),
  timeZone: z.enum(["local", "utc"]).catch("local"),
  /** Seconds between two reads of a list while it is live; 0: never. */
  live: z.union([z.literal(0), z.literal(2), z.literal(5), z.literal(10), z.literal(30)]).catch(5),
  /** One-key shortcuts (j, k, g r…), which a screen reader user may want off. */
  shortcuts: z.boolean().catch(true),
  pageSize: z.union([z.literal(25), z.literal(50), z.literal(100)]).catch(50),
  sidebar: z.enum(["open", "closed"]).catch("open"),
  /**
   * The view a workflow file opens in, in the editor (ADR 0019): the Pile by default, the one the
   * big test preferred; a view chosen once stays.
   */
  editorView: z.enum(["organigram", "pile", "code"]).catch("pile"),
  /** The view an event file opens in (V3-evenement-table): its form by default. */
  eventView: z.enum(["form", "code"]).catch("form"),
  /** The view a table file opens in (gardening test of 2026-12-14, J3): its form by default. */
  tableView: z.enum(["form", "code"]).catch("form"),
  /** A CSV file opens as a table of its rows, or as its source (V3-fichier-ordinaire). */
  csvView: z.enum(["table", "source"]).catch("table"),
  /**
   * A Markdown file opens with its preview beside its source, as a workflow's documentation does
   * (V3-fichier-ordinaire), or with one of them alone.
   */
  markdownView: z.enum(["split", "source", "preview"]).catch("split"),
  /**
   * How the explorer shows the secondary files (`isSecondary`): greyed by default, as the owner
   * chose (P14 A), a taste of reading rather than a rule of the project.
   */
  secondaryFiles: z.enum(["normal", "dimmed", "hidden"]).catch("dimmed"),
  /**
   * The explorer shows only the files of elements and the folders that hold one (ADR 0019,
   * « Éléments seulement »), what is open or has a draft kept.
   */
  elementsOnly: z.boolean().catch(false),
  /**
   * The chains and the groups of the Flux folded, by project id (R-flux-chaines): a way of reading
   * kept in this browser. A list that does not read is dropped alone.
   */
  fluxFolded: z
    .record(z.string(), z.unknown())
    .transform((lists) =>
      Object.fromEntries(
        Object.entries(lists).filter(
          (entry): entry is [string, string[]] =>
            Array.isArray(entry[1]) && entry[1].every((key) => typeof key === "string"),
        ),
      ),
    )
    .catch({}),
  /** The project and the environment visited last: the sidebar of a page with none shows them. */
  lastPlace: z.object({ project: z.string(), environment: z.string() }).nullable().catch(null),
  /**
   * The project and the environment with a test mode, Local or Dev, visited last: the test mode
   * drives it while the console shows Staging or Production, which have none.
   */
  lastTested: z.object({ project: z.string(), environment: z.string() }).nullable().catch(null),
  /**
   * When each project was last opened in this browser, by its id, which its card on the home page
   * says: a date that does not read is dropped alone.
   */
  opened: z
    .record(z.string(), z.unknown())
    .transform((dates) =>
      Object.fromEntries(
        Object.entries(dates).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === "string" && !Number.isNaN(Date.parse(entry[1])),
        ),
      ),
    )
    .catch({}),
  /**
   * The files opened last in the editor, by project id, the latest first, which the home of the
   * editor lists (V3-accueil): a list that does not read is dropped alone.
   */
  recentFiles: z
    .record(z.string(), z.unknown())
    .transform((lists) =>
      Object.fromEntries(
        Object.entries(lists)
          .filter(
            (entry): entry is [string, string[]] =>
              Array.isArray(entry[1]) && entry[1].every((file) => typeof file === "string"),
          )
          .map(([project, files]) => [project, files.slice(0, RECENT_FILES)]),
      ),
    )
    .catch({}),
  /** The layout of each table, by its id. */
  tables: z.record(z.string(), columnsSchema).catch({}),
  /** The width in pixels the viewer gave a drawer, by its id: one that does not read is dropped. */
  drawers: z
    .record(z.string(), z.unknown())
    .transform((widths) =>
      Object.fromEntries(
        Object.entries(widths).filter(
          (entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0,
        ),
      ),
    )
    .catch({}),
  /**
   * Who commits from the editor (ADR 0020): kept in this browser until the tool has accounts.
   * Empty until the viewer gives them.
   */
  author: z
    .object({ name: z.string().max(200), email: z.string().max(320) })
    .catch({ name: "", email: "" }),
});
export type Preferences = z.infer<typeof preferencesSchema>;

export const DEFAULT_PREFERENCES: Preferences = preferencesSchema.parse({});

function read(): Preferences {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "{}");
    return preferencesSchema.parse(typeof saved === "object" && saved !== null ? saved : {});
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

/**
 * `next`, with what did not change kept from `before`: a reader of one part of the preferences
 * (a theme, the layout of one table) renders again only when that part changes.
 */
function share(before: Preferences, next: Preferences): Preferences {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (same(before, next)) {
    return before;
  }
  const tables = Object.fromEntries(
    Object.entries(next.tables).map(([id, table]) => {
      const kept = before.tables[id];
      return [id, kept && same(kept, table) ? kept : table];
    }),
  );
  return { ...next, tables: same(before.tables, tables) ? before.tables : tables };
}

// Through `read`: a browser that refuses the site its storage throws on `localStorage` itself.
let current = read();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

// Another tab wrote: this one takes it, or its next write would put back what it had.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === PREFERENCES_KEY || event.key === null) {
      current = share(current, read());
      notify();
    }
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The preferences, read again whenever one changes. */
export function usePreferences() {
  return useSyncExternalStore(subscribe, () => current);
}

/**
 * One preference, or one part of them: the component renders again only when it changes. `select`
 * picks a value or a part as it is (`(p) => p.tables.runs`), never one it builds: a new object at
 * each read would never be the same.
 */
export function usePreference<T>(select: (preferences: Preferences) => T): T {
  return useSyncExternalStore(subscribe, () => select(current));
}

export function getPreferences() {
  return current;
}

export function setPreferences(change: Partial<Preferences>) {
  current = share(current, preferencesSchema.parse({ ...current, ...change }));
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(current));
  } catch {
    // A private window may refuse it: the choice holds until the page closes.
  }
  notify();
}

/** Back to the defaults: every preference, or only what `keys` names. */
export function resetPreferences(keys?: (keyof Preferences)[]) {
  setPreferences(
    keys === undefined
      ? DEFAULT_PREFERENCES
      : Object.fromEntries(keys.map((key) => [key, DEFAULT_PREFERENCES[key]])),
  );
}

/** A file opened in the editor of a project: first of the files opened last, once. */
export function rememberFile(project: string, path: string) {
  const files = current.recentFiles[project] ?? [];
  if (files[0] === path) return;
  setPreferences({
    recentFiles: {
      ...current.recentFiles,
      [project]: [path, ...files.filter((file) => file !== path)].slice(0, RECENT_FILES),
    },
  });
}

export function setTablePreferences(table: string, change: Partial<ColumnPreferences>) {
  const before = current.tables[table] ?? NO_LAYOUT;
  setPreferences({ tables: { ...current.tables, [table]: { ...before, ...change } } });
}

/** Back to the layout a table gives its columns: its entry in the preferences goes. */
export function resetTablePreferences(table: string) {
  setPreferences({
    tables: Object.fromEntries(Object.entries(current.tables).filter(([id]) => id !== table)),
  });
}

/** What is folded in the Flux of a project; nothing: its entry goes. */
export function setFluxFolded(project: string, keys: string[]) {
  const others = Object.entries(current.fluxFolded).filter(([id]) => id !== project);
  setPreferences({
    fluxFolded: Object.fromEntries(keys.length === 0 ? others : [...others, [project, keys]]),
  });
}

/** A drawer at `width`, or back to its own width (`undefined`): its entry goes. */
export function setDrawerWidth(drawer: string, width: number | undefined) {
  const others = Object.entries(current.drawers).filter(([id]) => id !== drawer);
  setPreferences({
    drawers: Object.fromEntries(width === undefined ? others : [...others, [drawer, width]]),
  });
}

/** The background of each theme in sRGB (`--background` of styles.css), for the browser around it. */
const THEME_COLOR = { dark: "#0d0e11", light: "#ffffff" } as const;

/**
 * Applies the theme, the density and the size of the text to the page; styles.css sizes the text
 * from `data-text-size`, one step larger on a touch screen.
 */
export function applyPreferences(preferences: Preferences, root = document.documentElement) {
  const dark =
    preferences.theme === "dark" ||
    (preferences.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  // A new theme is drawn at once: without this, every control with a colour transition would
  // fade to it on its own while the rest of the page snaps.
  const switching = root.classList.contains("dark") !== dark;
  if (switching) {
    root.dataset.switching = "";
  }
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
  root.dataset.density = preferences.density;
  root.dataset.textSize = preferences.textSize;
  // A size set inline (an older first script) would win over the one styles.css gives.
  root.style.removeProperty("font-size");
  root
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", THEME_COLOR[dark ? "dark" : "light"]);
  if (switching) {
    // The new colours are computed while transitions are off, then they are on again.
    void getComputedStyle(root.ownerDocument.body ?? root).color;
    setTimeout(() => delete root.dataset.switching, 0);
  }
}
