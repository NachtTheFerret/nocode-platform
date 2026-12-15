import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { Time } from "#src/components/time";
import { DEFAULT_PREFERENCES } from "#src/lib/preferences";
import { absolute, ago, describe as describeDate, duration, fromNow, useNow } from "#src/lib/time";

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

// The clock of the server two seconds ahead of the browser's: « lu dans 2 secondes » (gardening
// test of 2026-12-15, K4).
describe("a date ahead of the clock of the browser", () => {
  const ahead = (ms: number) => before(-ms);
  const relative = { ...DEFAULT_PREFERENCES, dates: "relative" } as const;

  it("is now for what is past, and as it is for what may be ahead (K4)", () => {
    expect(ago(ahead(2000), now)).toBe("maintenant");
    expect(ago(ahead(5 * 60_000), now)).toBe("maintenant");
    expect(describeDate(ahead(2000), relative, now).shown).toBe("maintenant");

    expect(fromNow(ahead(5 * 60_000), now)).toBe("dans 5 minutes");
    expect(fromNow(before(5 * 60_000), now)).toBe("il y a 5 minutes");
    const wake = describeDate(ahead(5 * 60_000), relative, now, { mayBeAhead: true });
    expect(wake.shown).toBe("dans 5 minutes");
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

describe("a date", () => {
  const iso = "2026-11-10T09:05:07.042Z";
  const at = Date.parse("2026-11-10T09:08:07.042Z");

  it("reads relative by default, with its full value, local and UTC, in its title", () => {
    const { shown, title } = describeDate(iso, DEFAULT_PREFERENCES, at);

    expect(shown).toBe("il y a 3 minutes");
    expect(title).toContain("10/11/2026 09:05:07.042 UTC");
    expect(title).toContain(iso);
  });

  it("reads absolute in UTC when the viewer asks", () => {
    const utc = { ...DEFAULT_PREFERENCES, dates: "absolute", timeZone: "utc" } as const;

    expect(describeDate(iso, utc, at).shown).toBe("10/11/2026 09:05:07 UTC");
    expect(absolute(iso, "utc", { milliseconds: true })).toBe("10/11/2026 09:05:07.042 UTC");
  });
});

describe("the clock of the page", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads a date shown between two of its ticks at the time it is shown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = await render(createElement(Time, { value: new Date().toISOString() }));
    await expect.element(first.locator).toHaveTextContent("maintenant");

    // 10 s later, before the next tick: a run that starts now has not started « dans 10 secondes ».
    vi.setSystemTime(Date.now() + 10_000);
    const second = await render(createElement(Time, { value: new Date().toISOString() }));

    await expect.element(second.locator).toHaveTextContent("maintenant");
    // The dates already shown move on with it.
    await expect.element(first.locator).toHaveTextContent("il y a 10 secondes");
  });

  it("moves on once for a render that takes long, not again for each render it causes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    let renders = 0;
    // A render of 600 ms on the clock: a large value, a slow phone.
    function Slow() {
      const now = useNow();
      // oxlint-disable-next-line react/globals -- it stands for a slow render: the clock moves as it renders
      renders += 1;
      vi.setSystemTime(start + renders * 600);
      return createElement("span", null, now);
    }

    const screen = await render(createElement(Slow));

    expect(screen.container.textContent).toMatch(/^\d+$/);
    // One catch-up, and the render it causes: never a chain of them until React gives up.
    expect(renders).toBeLessThanOrEqual(3);
  });
});
