import { useLayoutEffect, useSyncExternalStore } from "react";

import type { Preferences } from "#src/lib/preferences";
import { ago } from "#src/lib/runs";

// Dates as a viewer chose to read them: relative or absolute, local or UTC. Every relative date of
// the page is moved on by one clock, not one timer each.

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

/** Moves the clock on when it lags, and every date of the page with it. */
function catchUp() {
  if (now === undefined || Date.now() - now >= LAG_MS) {
    tick();
  }
}

/**
 * The time of the page, moved on every 15 s for relative dates, and whenever a date renders while
 * the clock lags: a row that comes between two ticks reads the time it comes at, not one 15 s old.
 */
export function useNow() {
  const value = useSyncExternalStore(subscribe, snapshot);
  // Before the paint: the dates the move renders again are drawn once, at the right time.
  useLayoutEffect(catchUp);
  return value;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function format(options: Intl.DateTimeFormatOptions & { timeZone?: string }) {
  const key = JSON.stringify(options);
  let found = formats.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat("fr", options);
    formats.set(key, found);
  }
  return found;
}

/** « 10/11/2026 18:39:52 », in the zone the viewer chose, to the millisecond when asked. */
export function absolute(
  iso: string,
  timeZone: Preferences["timeZone"],
  { milliseconds = false }: { milliseconds?: boolean } = {},
) {
  return format({
    dateStyle: "short",
    timeStyle: "medium",
    ...(timeZone === "utc" && { timeZone: "UTC" }),
  })
    .format(new Date(iso))
    .concat(milliseconds ? `.${String(new Date(iso).getUTCMilliseconds()).padStart(3, "0")}` : "")
    .concat(timeZone === "utc" ? " UTC" : "");
}

/** What a date reads as, by the preferences, and its full value for a tooltip. */
export function describe(iso: string, preferences: Preferences, at = Date.now()) {
  const shown =
    preferences.dates === "relative" ? ago(iso, at) : absolute(iso, preferences.timeZone);
  const local = absolute(iso, "local", { milliseconds: true });
  const utc = absolute(iso, "utc", { milliseconds: true });
  return { shown, title: `${local} · ${utc} · ${iso}` };
}
