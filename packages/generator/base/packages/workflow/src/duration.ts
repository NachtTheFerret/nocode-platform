import type { Duration } from "./context";

const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

export function toMilliseconds(duration: Duration): number {
  const match =
    typeof duration === "string" ? /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(duration) : null;
  const milliseconds = match
    ? Number(match[1]) * UNITS[match[2] as keyof typeof UNITS]
    : (duration as number);
  if (typeof milliseconds !== "number" || !Number.isFinite(milliseconds) || milliseconds < 0) {
    throw new Error(`Invalid duration: ${duration}`);
  }
  return milliseconds;
}
