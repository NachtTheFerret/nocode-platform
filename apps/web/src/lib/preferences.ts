import { useSyncExternalStore } from "react";
import { z } from "zod";

// What each viewer sets for themselves, kept in this browser: the theme, the density, how dates
// and durations read, the live refresh, the shortcuts, the columns of the tables. A field that
// does not read (an older version, a hand edit) falls back to its default alone.

export const PREFERENCES_KEY = "nocode.preferences";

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

export const preferencesSchema = z.object({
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
  /** The layout of each table, by its id. */
  tables: z.record(z.string(), columnsSchema).catch({}),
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
      current = read();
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

export function getPreferences() {
  return current;
}

export function setPreferences(change: Partial<Preferences>) {
  current = preferencesSchema.parse({ ...current, ...change });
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

export function setTablePreferences(table: string, change: Partial<ColumnPreferences>) {
  const before = current.tables[table] ?? { order: [], hidden: [], sizes: {}, pinned: [] };
  setPreferences({ tables: { ...current.tables, [table]: { ...before, ...change } } });
}

/** Relative to the size the browser sets, which the viewer may have raised. */
const TEXT_SIZES = { small: "87.5%", medium: "93.75%", large: "100%" } as const;

/** Applies the theme, the density and the size of the text to the page. */
export function applyPreferences(preferences: Preferences, root = document.documentElement) {
  const dark =
    preferences.theme === "dark" ||
    (preferences.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
  root.dataset.density = preferences.density;
  root.style.fontSize = TEXT_SIZES[preferences.textSize];
}
