import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { Time } from "#src/components/time";
import { DEFAULT_PREFERENCES } from "#src/lib/preferences";
import { absolute, describe as describeDate } from "#src/lib/time";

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
});
