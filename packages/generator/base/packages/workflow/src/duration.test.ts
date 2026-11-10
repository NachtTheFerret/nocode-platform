import { describe, expect, it } from "vitest";

import type { Duration } from "./context";
import { toMilliseconds } from "./duration";

describe("a duration", () => {
  it.each<[Duration, number]>([
    [250, 250],
    [0, 0],
    ["300ms", 300],
    ["1.5s", 1500],
    ["2m", 120_000],
    ["1h", 3_600_000],
    ["1d", 86_400_000],
  ])("reads %s", (duration, expected) => {
    expect(toMilliseconds(duration)).toBe(expected);
  });

  it.each(["", "soon", "5", "5 s", "-1s", "1w"])("refuses %j", (duration) => {
    expect(() => toMilliseconds(duration as Duration)).toThrow("Invalid duration");
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("refuses %d", (duration) => {
    expect(() => toMilliseconds(duration)).toThrow("Invalid duration");
  });
});
