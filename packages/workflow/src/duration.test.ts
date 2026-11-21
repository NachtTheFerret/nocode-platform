import { describe, expect, it } from "vitest";

import type { Duration } from "./context";
import { MAX_DURATION_MS, toMilliseconds } from "./duration";

describe("a duration", () => {
  it.each<[Duration, number]>([
    [250, 250],
    [0, 0],
    ["300ms", 300],
    ["1.5s", 1500],
    ["2m", 120_000],
    ["1h", 3_600_000],
    ["1d", 86_400_000],
    ["36500d", MAX_DURATION_MS],
  ])("reads %s", (duration, expected) => {
    expect(toMilliseconds(duration)).toBe(expected);
  });

  // Past what Postgres can add to a date, the run would crash at every attempt, never failing.
  it.each(["", "soon", "5", "5 s", "-1s", "1w", "36501d", "999999999d"])(
    "refuses %j",
    (duration) => {
      expect(() => toMilliseconds(duration as Duration)).toThrow("Invalid duration");
    },
  );

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, MAX_DURATION_MS + 1])(
    "refuses %d",
    (duration) => {
      expect(() => toMilliseconds(duration)).toThrow("Invalid duration");
    },
  );
});
