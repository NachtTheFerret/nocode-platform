import {
  type Frame,
  type Locator,
  type Page,
  type Request,
  type Response,
  test as base,
} from "@playwright/test";

import { NOW } from "#fixtures/data";
import { type E2eFixture, readFixture, type ShopEnvironment } from "#fixtures/environments";

// What the specs of the console share: the paths over what the global setup created, and a way
// to open a page that is drawn the same at every run.

/** The preferences of the console a test may set, as it keeps them under PREFERENCES_KEY. */
interface Preferences {
  language?: "en" | "fr";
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

// The specs read the console in French, unless they say another language: `smoke.spec.ts` opens it
// as a new viewer, in English.
export const PREFERENCES_KEY = "nocode.preferences";

/** The pages of the console over what the global setup created. */
function pathsOf(fixture: E2eFixture) {
  const environment = (name: ShopEnvironment = "staging") => {
    const { projectId, environmentId } = fixture.shop.environments[name];
    return `/projects/${projectId}/environments/${environmentId}`;
  };
  return {
    home: "/",
    newProject: "/projects/new",
    settings: "/settings",
    shop: `/projects/${fixture.shop.id}`,
    projectSettings: `/projects/${fixture.shop.id}/settings`,
    environmentSettings: (name: ShopEnvironment = "staging") => `${environment(name)}/settings`,
    long: `/projects/${fixture.long.id}`,
    longEnvironment: `/projects/${fixture.long.id}/environments/${fixture.long.environment}`,
    environment,
    workflows: (name: ShopEnvironment = "staging") => `${environment(name)}/workflows`,
    monitoring: (name: ShopEnvironment = "staging") => `${environment(name)}/monitoring`,
    database: (name: ShopEnvironment = "staging") => `${environment(name)}/database`,
    flux: (search = "") =>
      `/projects/${fixture.flux.id}/environments/${fixture.flux.environment}/flux${search}`,
    fluxDatabase: (search = "") =>
      `/projects/${fixture.flux.id}/environments/${fixture.flux.environment}/database${search}`,
    fluxEvents: () =>
      `/projects/${fixture.flux.id}/environments/${fixture.flux.environment}/events`,
    fluxRuns: (search = "") =>
      `/projects/${fixture.flux.id}/environments/${fixture.flux.environment}/runs${search}`,
    fluxApplication: (app = "api") =>
      `/projects/${fixture.flux.id}/environments/${fixture.flux.environment}/apps/${app}`,
    workflow: (slug = "ship-order") =>
      `/projects/${fixture.flux.id}/environments/${fixture.flux.environment}/workflows/${slug}`,
    application: (app = "api", name: ShopEnvironment = "staging") =>
      `${environment(name)}/apps/${app}`,
    runs: (search: Record<string, string> = {}, name: ShopEnvironment = "staging") => {
      const query = new URLSearchParams(search).toString();
      return `${environment(name)}/runs${query ? `?${query}` : ""}`;
    },
    run: (runId: string, step?: string, name: ShopEnvironment = "staging") =>
      `${environment(name)}/runs/${runId}${step === undefined ? "" : `?step=${encodeURIComponent(step)}`}`,
  };
}
export type Paths = ReturnType<typeof pathsOf>;

/**
 * Waits until the page is drawn as it will stay: its fonts loaded, its heading there, nothing
 * loading or marked busy, no environment still being checked, its transitions over. Never a
 * fixed delay.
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
      !loading &&
      // The line of an environment whose state has not come yet: text, not a status.
      !document.body.textContent?.includes("Vérification…")
    );
  });
  await still(page);
}

/**
 * How long the network stays quiet after the load before the page counts as loaded: above the
 * longest gap measured between two requests of a page (154 ms, between the projects and the
 * states of their environments, the CPU slowed six times), half of the 500 ms of `networkidle`.
 */
const QUIET_MS = 250;

/** How long a page may keep the network busy after its load: half of the test timeout. */
const QUIET_DEADLINE_MS = 15_000;

/**
 * Goes to `path`, and waits for its load, then for QUIET_MS without a request in flight. Past
 * QUIET_DEADLINE_MS it fails with what is still in flight; it stops when the page closes.
 *
 * The document it leaves may still ask for something while the next one comes (the version of a run
 * just opened), and Chromium does not always say how that ended: what was asked before the new
 * document is the old one's, and is not waited for.
 */
async function gotoQuiet(page: Page, path: string) {
  const inFlight = new Set<Request>();
  let last = Date.now();
  const started = (request: Request) => {
    inFlight.add(request);
    last = Date.now();
  };
  const ended = (request: Request) => {
    inFlight.delete(request);
    last = Date.now();
  };
  // The answer first: the old document may still change its own address before it.
  let answered = false;
  let replaced = false;
  const received = (response: Response) => {
    const request = response.request();
    answered ||= request.isNavigationRequest() && request.frame() === page.mainFrame();
  };
  const navigated = (frame: Frame) => {
    if (!answered || replaced || frame !== page.mainFrame()) return;
    replaced = true;
    for (const request of inFlight) {
      if (!request.isNavigationRequest()) inFlight.delete(request);
    }
  };
  page.on("response", received);
  page.on("framenavigated", navigated);
  page.on("request", started);
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  try {
    await page.goto(path, { waitUntil: "load" });
    const deadline = Date.now() + QUIET_DEADLINE_MS;
    while (!page.isClosed() && (inFlight.size > 0 || Date.now() - last < QUIET_MS)) {
      if (Date.now() > deadline) {
        const urls = [...inFlight].map((request) => request.url());
        throw new Error(
          `${path} kept the network busy for ${QUIET_DEADLINE_MS} ms; still in flight: ${urls.join(", ") || "none, but requests kept starting"}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    page.off("response", received);
    page.off("framenavigated", navigated);
    page.off("request", started);
    page.off("requestfinished", ended);
    page.off("requestfailed", ended);
  }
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
  /**
   * When the page counts as loaded: QUIET_MS without a request after its load (the default),
   * or Playwright's `networkidle`, 500 ms, for a test that measures what shifts as it loads.
   */
  until?: "quiet" | "networkidle";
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

interface WorkerFixtures {
  /**
   * The name of the Playwright project. A test that is not for a project is not scheduled there
   * (`where`, tests/projects.ts).
   */
  projectName: string;
}

export const test = base.extend<Fixtures, WorkerFixtures>({
  projectName: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads the dependencies of a fixture from its pattern.
    async ({}, provide, workerInfo) => {
      await provide(workerInfo.project.name);
    },
    { scope: "worker" },
  ],
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads the dependencies of a fixture from its pattern.
  fixture: async ({}, provide) => {
    await provide(readFixture());
  },
  paths: async ({ fixture }, provide) => {
    await provide(pathsOf(fixture));
  },
  openConsole: async ({ page }, provide) => {
    let opened = 0;
    await provide(async (path, { preferences = {}, until = "quiet" } = {}) => {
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
        {
          key: PREFERENCES_KEY,
          value: JSON.stringify({ language: "fr", live: 0, ...preferences }),
          order: opened,
        },
      );
      if (until === "networkidle") {
        await page.goto(path, { waitUntil: "networkidle" });
      } else {
        await gotoQuiet(page, path);
      }
      await settled(page);
    });
  },
});

/** The width of the viewport the test set. */
export const widthOf = (page: Page) => page.viewportSize()!.width;

/**
 * A tap on a touch screen (a project with `hasTouch`), a click with a mouse, at the middle of the
 * element where it is drawn, as a finger or a pointer does it: no scroll first. Playwright brings
 * what it taps or clicks into view, and the static place of a sticky header is the top of the page.
 */
export async function pressWhereItIs(page: Page, locator: Locator) {
  const { left, top, width, height } = await locator.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { left, top, width, height };
  });
  const [x, y] = [left + width / 2, top + height / 2];
  if (test.info().project.use.hasTouch) {
    await page.touchscreen.tap(x, y);
  } else {
    await page.mouse.click(x, y);
  }
}

export { expect } from "@playwright/test";
