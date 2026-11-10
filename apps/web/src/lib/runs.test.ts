import { describe, expect, it } from "vitest";

import { ago, duration } from "#src/lib/runs";

const now = Date.parse("2026-11-10T12:00:00.000Z");
const before = (ms: number) => new Date(now - ms).toISOString();

describe("ago", () => {
  it("says a moment in the unit that suits it", () => {
    expect(ago(before(30_000), now)).toBe("il y a 30 secondes");
    expect(ago(before(3 * 60_000), now)).toBe("il y a 3 minutes");
    expect(ago(before(2 * 3_600_000), now)).toBe("il y a 2 heures");
    expect(ago(null, now)).toBe("—");
  });

  it("goes to the next unit once rounded up to it", () => {
    expect(ago(before(59_600), now)).toBe("il y a 1 minute");
    expect(ago(before(59.6 * 60_000), now)).toBe("il y a 1 heure");
  });
});

describe("duration", () => {
  it("says a duration in the unit that suits it", () => {
    expect(duration(before(40), before(0))).toBe("40 ms");
    expect(duration(before(1200), before(0))).toBe("1,2 s");
    expect(duration(before(65 * 60_000), before(0))).toBe("1 h 5 min");
    expect(duration(before(3 * 60_000), null, now)).toBe("3 min");
  });

  it("goes to the next unit once rounded up to it", () => {
    expect(duration(before(59_960), before(0))).toBe("1 min");
  });
});
