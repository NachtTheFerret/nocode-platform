import { describe, expect, it } from "vitest";

import { bucketLabel, sumPerBucket, windowStart } from "#src/lib/stats";

const NOW = Date.parse("2026-12-12T14:37:21.500Z");

describe("the window of the charts", () => {
  it("starts on a bucket of the zone the viewer chose, the bucket of now the last", () => {
    expect(windowStart("1h", NOW, "utc")).toBe("2026-12-12T13:40:00.000Z");
    expect(windowStart("24h", NOW, "utc")).toBe("2026-12-11T15:00:00.000Z");
    expect(windowStart("7j", NOW, "utc")).toBe("2026-12-06T00:00:00.000Z");
    expect(windowStart("30j", NOW, "utc")).toBe("2026-11-13T00:00:00.000Z");
  });

  it("starts at the viewer's own midnight and hour in their zone", () => {
    const day = new Date(windowStart("7j", NOW, "local"));
    expect([day.getHours(), day.getMinutes(), day.getSeconds()]).toEqual([0, 0, 0]);
    const hour = new Date(windowStart("24h", NOW, "local"));
    expect([hour.getMinutes(), hour.getSeconds()]).toEqual([0, 0]);
    expect(NOW - hour.getTime()).toBeGreaterThan(23 * 3_600_000);
    expect(NOW - hour.getTime()).toBeLessThanOrEqual(24 * 3_600_000);
  });

  it("writes the axis by the size of the buckets", () => {
    expect(bucketLabel("2026-12-12T14:05:00.000Z", "5m", "utc")).toBe("14 h 05");
    expect(bucketLabel("2026-12-12T09:00:00.000Z", "1h", "utc")).toBe("9 h");
    expect(bucketLabel("2026-12-12T00:00:00.000Z", "1d", "utc")).toBe("12 déc.");
  });

  it("names a day by its middle: a day that starts an hour off after a change of time stays on its date", () => {
    // 24 hours after midnight before the change: 23 h the day before, or 1 h of the day.
    expect(bucketLabel("2026-12-11T23:00:00.000Z", "1d", "utc")).toBe("12 déc.");
    expect(bucketLabel("2026-12-12T01:00:00.000Z", "1d", "utc")).toBe("12 déc.");
  });

  it("adds up series bucket by bucket", () => {
    expect(
      sumPerBucket(
        [
          [1, 2, 3],
          [4, 0, 1],
        ],
        3,
      ),
    ).toEqual([5, 2, 4]);
    expect(sumPerBucket([], 2)).toEqual([0, 0]);
  });
});
