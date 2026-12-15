import { useLayoutEffect, useSyncExternalStore } from "react";

import { shownLanguage } from "#src/i18n/i18n";
import { formatMs, perLanguage } from "#src/lib/format";
import type { Preferences } from "#src/lib/preferences";

// Dates and durations as a viewer chose to read them: relative or absolute, local or UTC. Every
// relative date of the page is moved on by one clock, not one timer each.

const TICK_MS = 15_000;
/**
 * Behind the real time by this much or more, the clock moves on before a date that renders reads
 * it: under half a second, a run that just started never reads « dans 1 seconde ».
 */
const LAG_MS = 500;
/** Undefined while nothing reads it: the first reader starts it at the real time. */
let now: number | undefined;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function tick() {
  now = Date.now();
  for (const each of listeners) {
    each();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(tick, TICK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
      // The clock stands still while nothing reads it.
      now = undefined;
    }
  };
}

function snapshot() {
  now ??= Date.now();
  return now;
}

/** Set by a catch-up until its task ends: a render that a catch-up caused does not catch up again. */
let caughtUp = false;

/**
 * Moves the clock on when it lags, and every date of the page with it; once per task at most. A
 * render of half a second (a large value, a slow phone) would otherwise lag again behind the tick
 * it caused, tick again, synchronously, and so on until React gives up (« Maximum update depth »).
 */
function catchUp() {
  if (caughtUp || (now !== undefined && Date.now() - now < LAG_MS)) {
    return;
  }
  caughtUp = true;
  // A timer, not a frame: it still runs in a tab in the background.
  setTimeout(() => {
    caughtUp = false;
  });
  tick();
}

/**
 * The time of the page, moved on every 15 s for relative dates, and whenever a date renders while
 * the clock lags: a row that comes between two ticks reads the time it comes at, not one 15 s old.
 */
export function useNow() {
  return useEngineNow(null);
}

const still = () => () => {};
const none = () => 0;

/**
 * The clock of the engine: the time of Postgres that an answer of the admin API carries (`now`),
 * which every delay of the engine follows; the clock of the page only when the answer has none.
 * With it, nothing re-renders on the ticks of the page: the time moves on with each read.
 */
export function useEngineNow(serverNow: string | null | undefined) {
  const engine = serverNow ? Date.parse(serverNow) : null;
  const clock = useSyncExternalStore(
    engine === null ? subscribe : still,
    engine === null ? snapshot : none,
  );
  // Before the paint: the dates the move renders again are drawn once, at the right time.
  useLayoutEffect(() => {
    if (engine === null) {
      catchUp();
    }
  });
  return engine ?? clock;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function format(options: Intl.DateTimeFormatOptions & { timeZone?: string }) {
  const language = shownLanguage();
  const key = JSON.stringify([language, options]);
  let found = formats.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat(language, { hourCycle: "h23", ...options });
    formats.set(key, found);
  }
  return found;
}

/**
 * « 10/11/2026 18:39:52 », or « Nov 10, 2026, 18:39:52 » in English, whose readers do not agree on
 * which number is the month; in the zone the viewer chose, to the millisecond when asked.
 */
export function absolute(
  iso: string,
  timeZone: Preferences["timeZone"],
  { milliseconds = false }: { milliseconds?: boolean } = {},
) {
  return format({
    dateStyle: shownLanguage() === "en" ? "medium" : "short",
    timeStyle: "medium",
    ...(timeZone === "utc" && { timeZone: "UTC" }),
  })
    .format(new Date(iso))
    .concat(milliseconds ? `.${String(new Date(iso).getUTCMilliseconds()).padStart(3, "0")}` : "")
    .concat(timeZone === "utc" ? " UTC" : "");
}

/** What a date reads as, by the preferences, and its full value for a tooltip. */
export function describe(
  iso: string,
  preferences: Pick<Preferences, "dates" | "timeZone">,
  at = Date.now(),
  { mayBeAhead = false } = {},
) {
  const said = mayBeAhead ? fromNow : ago;
  const shown =
    preferences.dates === "relative" ? said(iso, at) : absolute(iso, preferences.timeZone);
  const local = absolute(iso, "local", { milliseconds: true });
  const utc = absolute(iso, "utc", { milliseconds: true });
  return { shown, title: `${local} · ${utc} · ${iso}` };
}

const relative = perLanguage(
  (language) => new Intl.RelativeTimeFormat(language, { numeric: "auto" }),
);
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["second", 60],
  ["minute", 60],
  ["hour", 24],
  ["day", 30],
  ["month", 12],
  ["year", Number.POSITIVE_INFINITY],
];

/**
 * « il y a 3 minutes »: a date that is past, « maintenant » at the latest. A server whose clock is
 * ahead of this browser's dated what it had just read « dans 2 secondes ».
 */
export function ago(iso: string | null, now = Date.now()) {
  return iso === null ? "—" : said(iso, Math.min(0, Date.parse(iso) - now));
}

/** « dans 3 minutes », « il y a 3 minutes »: a date that may be ahead, a wake-up, a lease. */
export function fromNow(iso: string, now = Date.now()) {
  return said(iso, Date.parse(iso) - now);
}

function said(iso: string, ms: number) {
  let amount = ms / 1000;
  for (const [unit, size] of STEPS) {
    // Rounded first: 59.6 seconds is a minute, not « 60 secondes ».
    const rounded = Math.round(amount);
    if (Math.abs(rounded) < size) {
      return relative().format(rounded, unit);
    }
    amount /= size;
  }
  return iso;
}

/** The milliseconds between two dates, until now for what is not finished. */
export function milliseconds(from: string | null, to: string | null, now = Date.now()) {
  return from === null
    ? null
    : Math.max(0, (to === null ? now : Date.parse(to)) - Date.parse(from));
}

/** « 40 ms », « 1,2 s », « 3 min », « 1 h 5 min »: until now for what is not finished. */
export function duration(from: string | null, to: string | null, now = Date.now()) {
  const ms = milliseconds(from, to, now);
  return ms === null ? "—" : formatMs(ms);
}
