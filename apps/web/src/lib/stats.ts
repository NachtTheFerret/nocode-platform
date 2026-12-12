import type { StatBucket } from "@repo/schemas";

import type { Preferences } from "#src/lib/preferences";

// The windows of the charts (ADR 0026): the period the viewer picks, its buckets, where they start
// and how their axis reads, on the hours and the days of the zone the viewer chose.

export const STAT_PERIODS = ["1h", "24h", "7j", "30j"] as const;
export type StatPeriod = (typeof STAT_PERIODS)[number];

interface Period {
  bucket: StatBucket;
  /** How many buckets the window holds, the one now falls in last. */
  count: number;
  /** As the toolbar writes it. */
  label: string;
  /** As a sentence says it: « sur les dernières 24 h ». */
  words: string;
}

/**
 * By 5 minutes over an hour, by the hour over a day, by the day beyond: never more than 30 bars.
 * Seven days by the hour would make 168, too thin to point at one.
 */
export const PERIODS: Record<StatPeriod, Period> = {
  "1h": { bucket: "5m", count: 12, label: "1 h", words: "la dernière heure" },
  "24h": { bucket: "1h", count: 24, label: "24 h", words: "les dernières 24 h" },
  "7j": { bucket: "1d", count: 7, label: "7 j", words: "les 7 derniers jours" },
  "30j": { bucket: "1d", count: 30, label: "30 j", words: "les 30 derniers jours" },
};

/**
 * Where the window of a period starts: the start of the bucket `now` falls in, its count less one
 * buckets back, on the viewer's own clock. The project counts its buckets from it (ADR 0026), so
 * that each bar is a whole hour, or a whole day from midnight. It moves once a bucket: the query
 * that names it is not asked again under a new key every second.
 */
export function windowStart(period: StatPeriod, now: number, timeZone: Preferences["timeZone"]) {
  const { bucket, count } = PERIODS[period];
  const start = new Date(now);
  const utc = timeZone === "utc";
  if (bucket === "5m") {
    start.setUTCSeconds(0, 0);
    const minutes = start.getUTCMinutes();
    start.setUTCMinutes(minutes - (minutes % 5) - 5 * (count - 1));
  } else if (bucket === "1h") {
    if (utc) {
      start.setUTCMinutes(0, 0, 0);
      start.setUTCHours(start.getUTCHours() - (count - 1));
    } else {
      start.setMinutes(0, 0, 0);
      start.setHours(start.getHours() - (count - 1));
    }
  } else if (utc) {
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() - (count - 1));
  } else {
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (count - 1));
  }
  return start.toISOString();
}

const formats = new Map<string, Intl.DateTimeFormat>();

function format(options: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify(options);
  let found = formats.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat("fr", options);
    formats.set(key, found);
  }
  return found;
}

/** Half a day: what the label of a day reads at (see `bucketLabel`). */
const HALF_DAY_MS = 12 * 60 * 60_000;

/**
 * What the axis writes under a bucket: « 14 h 05 » by 5 minutes, « 14 h » by the hour, « 12 déc. »
 * by the day. A day bucket lasts 24 hours from local midnight: past a change of summer time, it
 * starts at 23 h or 1 h, so it is read at its middle, which stays on its day.
 */
export function bucketLabel(
  iso: string,
  // A minute too: the measures of an app over its last hour (revision 9).
  bucket: StatBucket | "1m",
  timeZone: Preferences["timeZone"],
) {
  const zone = timeZone === "utc" ? { timeZone: "UTC" } : {};
  const at = Date.parse(iso);
  if (bucket === "1d") {
    return format({ day: "numeric", month: "short", ...zone }).format(at + HALF_DAY_MS);
  }
  const parts = format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...zone })
    .formatToParts(at)
    .reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
  const hour = String(Number(parts.hour));
  return bucket === "1h" ? `${hour} h` : `${hour} h ${parts.minute}`;
}

/** The values of each bucket, added up over several series of the same buckets. */
export function sumPerBucket(series: readonly (readonly number[])[], length: number) {
  const sums = Array.from({ length }, () => 0);
  for (const values of series) {
    values.forEach((value, index) => {
      sums[index] = (sums[index] ?? 0) + value;
    });
  }
  return sums;
}
