import { type Page, test as base } from "@playwright/test";

import { NOW } from "#fixtures/data";
import { type E2eFixture, readFixture, type ShopEnvironment } from "#fixtures/environments";

// What the specs of the console share: the paths over what the global setup created, and a way
// to open a page that is drawn the same at every run.

/** The preferences of the console a test may set, as it keeps them under PREFERENCES_KEY. */
export interface Preferences {
  theme?: "dark" | "light" | "system";
  density?: "compact" | "comfort";
  textSize?: "small" | "medium" | "large";
  dates?: "relative" | "absolute";
  timeZone?: "local" | "utc";
  /** Seconds between two reads of a list; 0: never. */
  live?: 0 | 2 | 5 | 10 | 30;
  shortcuts?: boolean;
  pageSize?: 25 | 50 | 100;
  sidebar?: "open" | "closed";
  tables?: Record<string, unknown>;
}

export const PREFERENCES_KEY = "nocode.preferences";

/** The pages of the console over what the global setup created. */
export function pathsOf(fixture: E2eFixture) {
  const environment = (name: ShopEnvironment = "local") =>
    `/projects/${fixture.shop.id}/environments/${fixture.shop.environments[name]}`;
  return {
    home: "/",
    settings: "/settings",
    shop: `/projects/${fixture.shop.id}`,
    long: `/projects/${fixture.long.id}`,
    longEnvironment: `/projects/${fixture.long.id}/environments/${fixture.long.environment}`,
    environment,
    runs: (search: Record<string, string> = {}, name: ShopEnvironment = "local") => {
      const query = new URLSearchParams(search).toString();
      return `${environment(name)}/runs${query ? `?${query}` : ""}`;
    },
    run: (runId: string, step?: string, name: ShopEnvironment = "local") =>
      `${environment(name)}/runs/${runId}${step === undefined ? "" : `?step=${encodeURIComponent(step)}`}`,
  };
}
export type Paths = ReturnType<typeof pathsOf>;

/**
 * Waits until the page is drawn as it will stay: its fonts loaded, its heading there, nothing
 * loading or marked busy, its transitions over. Never a fixed delay.
 */
export async function settled(page: Page) {
  await page.waitForFunction(() => {
    const loading = [...document.querySelectorAll('[role="status"]')].some((element) =>
      /Chargement/.test(element.textContent ?? ""),
    );
    return (
      document.fonts.status === "loaded" &&
      document.querySelector("main h1") !== null &&
      document.querySelector('[aria-busy="true"]') === null &&
      !loading
    );
  });
  await still(page);
}

/** Waits until the transitions and the animations that end have ended (2 s at most), and two frames. */
export async function still(page: Page) {
  await page.evaluate(async () => {
    // An endless animation (a spinner) never finishes; one that is paused, not for a while.
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.race([
      Promise.all(finite.map((animation) => animation.finished.catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

interface OpenOptions {
  /** On top of `live: 0`: the list is read once, unless a test is about the live mode. */
  preferences?: Preferences;
}

interface Fixtures {
  /** What the global setup created. */
  fixture: E2eFixture;
  paths: Paths;
  /**
   * Opens `path` with the clock of the page at NOW (timers still run), the preferences given,
   * and waits until the page is drawn. Called again, it applies its new preferences once: what
   * the page changes afterwards stays across reloads.
   */
  openConsole: (path: string, options?: OpenOptions) => Promise<void>;
}

export const test = base.extend<Fixtures>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads the dependencies of a fixture from its pattern.
  fixture: async ({}, provide) => {
    await provide(readFixture());
  },
  paths: async ({ fixture }, provide) => {
    await provide(pathsOf(fixture));
  },
  openConsole: async ({ page }, provide) => {
    let opened = 0;
    await provide(async (path, { preferences = {} } = {}) => {
      opened += 1;
      await page.clock.setFixedTime(NOW);
      await page.addInitScript(
        ({ key, value, order }) => {
          try {
            // Each call applies its preferences once in this tab; later documents keep the
            // choices the page made since.
            const applied = Number(sessionStorage.getItem("e2e.preferences") ?? 0);
            if (applied < order) {
              localStorage.setItem(key, value);
              sessionStorage.setItem("e2e.preferences", String(order));
            }
          } catch {
            // A document without storage (about:blank): nothing to set.
          }
        },
        { key: PREFERENCES_KEY, value: JSON.stringify({ live: 0, ...preferences }), order: opened },
      );
      await page.goto(path, { waitUntil: "networkidle" });
      await settled(page);
    });
  },
});

export { expect } from "@playwright/test";
