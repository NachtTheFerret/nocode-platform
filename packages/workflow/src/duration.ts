import type { Duration } from "./context";

const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/**
 * The longest a run sleeps, waits or backs off: 36500d. Postgres cannot add much more than
 * 290,000 years to a date, and past it every attempt would crash the run instead of failing it.
 */
export const MAX_DURATION_MS = 100 * 365 * UNITS.d;

export function toMilliseconds(duration: Duration): number {
  const match =
    typeof duration === "string" ? /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(duration) : null;
  const milliseconds = match
    ? Number(match[1]) * UNITS[match[2] as keyof typeof UNITS]
    : (duration as number);
  if (
    typeof milliseconds !== "number" ||
    !Number.isFinite(milliseconds) ||
    milliseconds < 0 ||
    milliseconds > MAX_DURATION_MS
  ) {
    throw new Error(`Invalid duration: ${duration}`);
  }
  return milliseconds;
}
