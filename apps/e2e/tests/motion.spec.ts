import { type Page } from "@playwright/test";

import { NOW, RUN } from "#fixtures/data";
import { cleaning, request } from "#fixtures/platform";
import { expect, type Paths, pressWhereItIs, still, test, widthOf } from "#tests/fixtures";
import { where } from "#tests/projects";

// What moves in the console, measured in the built app: a popup, a pane or a drawer comes in by
// a short fade with a hint of movement, never longer than its budget (motion.md, E); with the
// motion reduced, nothing moves at all; nothing loops at rest; nothing shifts as the pages load.

// Where a describe applies, by the width of the project (tests/projects.ts).
const BELOW_1024 = where(({ width }) => width < 1024);
const AT_1440_AND_768 = where(({ width }) => [1440, 768].includes(width));

interface Frame {
  at: number;
  left: number;
  top: number;
  width: number;
  height: number;
  opacity: number;
}

/**
 * Starts recording, at each frame for `ms`, the box and the opacity of what `selector` finds once
 * it is there: call it before the action that shows it, then await the result.
 */
async function recordFrames(page: Page, selector: string, ms = 500) {
  await page.evaluate(
    ({ selector, ms }) => {
      const frames: Frame[] = [];
      const start = performance.now();
      (window as unknown as { e2eFrames: Promise<Frame[]> }).e2eFrames = new Promise((resolve) => {
        const step = () => {
          const element = document.querySelector(selector);
          if (element) {
            const { left, top, width, height } = element.getBoundingClientRect();
            frames.push({
              at: performance.now() - start,
              left,
              top,
              width,
              height,
              opacity: Number(getComputedStyle(element).opacity),
            });
          }
          if (performance.now() - start < ms) {
            requestAnimationFrame(step);
          } else {
            resolve(frames);
          }
        };
        requestAnimationFrame(step);
      });
    },
    { selector, ms },
  );
  return () =>
    page.evaluate(() => (window as unknown as { e2eFrames: Promise<Frame[]> }).e2eFrames);
}

/** How the box moved over the frames, and for how long after it first showed. */
function motionOf(frames: Frame[]) {
  expect(frames.length, "the element showed").toBeGreaterThan(0);
  const last = frames.at(-1)!;
  const moved = Math.max(
    ...frames.map((frame) =>
      Math.max(
        Math.abs(frame.left - last.left),
        Math.abs(frame.top - last.top),
        Math.abs(frame.width - last.width),
        Math.abs(frame.height - last.height),
      ),
    ),
  );
  const changing = frames.filter(
    (frame) =>
      frame.opacity !== last.opacity ||
      Math.abs(frame.left - last.left) > 0.1 ||
      Math.abs(frame.top - last.top) > 0.1 ||
      Math.abs(frame.width - last.width) > 0.1,
  );
  const lasted = changing.length > 0 ? changing.at(-1)!.at - frames[0]!.at : 0;
  return { moved, lasted, faded: frames[0]!.opacity < last.opacity };
}

/** What each opener shows, and where it applies. */
interface Opener {
  name: string;
  /** The widths it applies at; every width when absent. */
  applies?: (width: number) => boolean;
  path: (paths: Paths) => string;
  selector: string;
  /** Its budget, in ms (motion.md: enter 150, panel 220), with a frame of slack. */
  budget: number;
  /** Where it fills the screen: a fade in place, with no scale (a zoom of the whole screen). */
  inPlace?: (width: number) => boolean;
  open: (page: Page) => Promise<void>;
}

const paletteButton = (page: Page) =>
  page.getByRole("button", { name: "Aller à un projet, un environnement ou un run" });

const OPENERS: Opener[] = [
  {
    // Its first opening, which mounts it already open.
    name: "the palette",
    path: (paths) => paths.environment(),
    selector: '[role="dialog"]:has([role="combobox"])',
    budget: 150 + 50,
    inPlace: (width) => width < 768,
    // Its button is in the sidebar; below, in the drawer.
    open: (page) =>
      widthOf(page) >= 1024
        ? pressWhereItIs(page, paletteButton(page))
        : page.keyboard.press("Control+k"),
  },
  {
    name: "the sheet of shortcuts",
    path: (paths) => paths.environment(),
    selector: '[role="dialog"]:has(dl)',
    budget: 150 + 50,
    open: (page) => page.keyboard.press("?"),
  },
  {
    name: "a menu of a filter",
    path: (paths) => paths.runs(),
    selector: '[role="menu"]',
    budget: 150 + 50,
    open: (page) => pressWhereItIs(page, page.getByRole("button", { name: /^Statut/ })),
  },
  {
    name: "the pane of a run",
    applies: (width) => width >= 768,
    path: (paths) => paths.runs(),
    selector: 'aside[aria-label="Le run choisi"]',
    budget: 220 + 50,
    open: (page) => pressWhereItIs(page, page.locator("[data-run]").first()),
  },
  {
    name: "the navigation drawer",
    applies: (width) => width < 1024,
    path: (paths) => paths.environment(),
    selector: '[role="dialog"][aria-modal="true"]',
    budget: 220 + 50,
    open: (page) =>
      pressWhereItIs(page, page.getByRole("button", { name: "Ouvrir la navigation" })),
  },
];

/** The details of a describe whose tests are for where `opener` applies (tests/projects.ts). */
const whereItApplies = ({ applies }: Opener) => where(({ width }) => applies?.(width) ?? true);

/** Opens `opener` on the page drawn, and how its box and its opacity went as it came in. */
async function entrance(page: Page, opener: Opener) {
  const frames = await recordFrames(page, opener.selector);
  await opener.open(page);
  return motionOf(await frames());
}

for (const opener of OPENERS) {
  test.describe("", whereItApplies(opener), () => {
    test(`brings ${opener.name} in with a short fade and a hint of movement, within its budget`, async ({
      page,
      paths,
      openConsole,
    }) => {
      await openConsole(opener.path(paths));
      const { moved, lasted, faded } = await entrance(page, opener);
      if (opener.inPlace?.(widthOf(page))) {
        expect(faded, "it fades in").toBe(true);
        expect(moved, "it does not move").toBeLessThanOrEqual(0.5);
      } else {
        expect(faded || moved > 0, "it comes in, rather than appear").toBe(true);
      }
      // A hint of direction, never a trip across the screen (the drawer slides its own width).
      expect(moved).toBeLessThanOrEqual(opener.name === "the navigation drawer" ? 400 : 24);
      expect(lasted).toBeLessThanOrEqual(opener.budget);
    });
  });
}

/**
 * How long, in ms, from the key that opens a dialog to the first frame it is in the page: read in
 * the page, from the moment the key reaches it. Closed again with Escape.
 */
async function showsAfter(page: Page, key: string, selector: string) {
  await page.evaluate((selector) => {
    const state = window as unknown as { e2eShown: Promise<number> };
    state.e2eShown = new Promise((resolve) => {
      addEventListener(
        "keydown",
        () => {
          const pressed = performance.now();
          const look = () => {
            if (document.querySelector(selector)) {
              resolve(performance.now() - pressed);
            } else {
              requestAnimationFrame(look);
            }
          };
          requestAnimationFrame(look);
        },
        { capture: true, once: true },
      );
    });
  }, selector);
  await page.keyboard.press(key);
  const ms = await page.evaluate(
    () => (window as unknown as { e2eShown: Promise<number> }).e2eShown,
  );
  await expect(page.locator(selector)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(selector)).toHaveCount(0);
  return ms;
}

/** The chunks of the palette and of the shortcuts the page asked for (each import preloads its own). */
const dialogChunks = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')]
      .map((link) => link.href)
      .filter((href) => /\/(?:command-palette|shortcuts-dialog)-[\w-]+\.js$/.test(href)),
  );

test("shows the palette and the sheet of shortcuts as fast the first time as after, once their code came at idle", async ({
  page,
  paths,
  openConsole,
}) => {
  await openConsole(paths.environment());
  // The code of both, fetched while the page was idle, and run: imported again here, it resolves
  // after the import of the app.
  await expect.poll(async () => (await dialogChunks(page)).length).toBe(2);
  await page.evaluate(
    async (urls) => {
      await Promise.all(urls.map((url) => import(url)));
    },
    await dialogChunks(page),
  );
  await still(page);
  const palette = '[role="dialog"]:has([role="combobox"])';
  const sheet = '[role="dialog"]:has(dl)';
  const first = {
    palette: await showsAfter(page, "Control+k", palette),
    sheet: await showsAfter(page, "?", sheet),
  };
  const again = {
    palette: await showsAfter(page, "Control+k", palette),
    sheet: await showsAfter(page, "?", sheet),
  };
  // A later opening takes a few frames; the first one, as many, never the wait of a code loading.
  for (const name of ["palette", "sheet"] as const) {
    expect(again[name], `${name}, opened again`).toBeLessThanOrEqual(150);
    expect(first[name], `${name}, opened the first time`).toBeLessThanOrEqual(150);
  }
});

test("fetches the code of the palette and of the shortcuts before they are asked for, in a browser that cannot say when it is idle (Safari)", async ({
  page,
  paths,
  openConsole,
}) => {
  // As in WebKit, which has no requestIdleCallback. After the clock of the page, which brings
  // its own: openConsole sets it again, and installs it once.
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(() => {
    for (const name of ["requestIdleCallback", "cancelIdleCallback"]) {
      Object.defineProperty(window, name, { value: undefined, configurable: true, writable: true });
    }
  });
  await openConsole(paths.environment());
  expect(await page.evaluate(() => typeof window.requestIdleCallback)).toBe("undefined");

  // No key pressed: their code comes all the same, a moment after the page.
  await expect.poll(async () => (await dialogChunks(page)).length).toBe(2);
});

/** The frames of the drawer after a flick, and when its backdrop was found gone. */
interface Flick {
  frames: { at: number; ending: boolean; left: number; opacity: number }[];
  gone: number;
}

// The drawer: the sidebar stays beside the page from 1024 px.
test.describe("", BELOW_1024, () => {
  test("lets the drawer follow the finger, its backdrop too, and carries it on after a flick, its backdrop fading", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.environment());
    await pressWhereItIs(page, page.getByRole("button", { name: "Ouvrir la navigation" }));
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer).toBeVisible();
    await still(page);
    // A finger, as the screen gets it: Playwright only taps.
    const input = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", x?: number) =>
      input.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x === undefined ? [] : [{ x, y: page.viewportSize()!.height / 2 }],
      });
    const box = (await drawer.boundingBox())!;
    const start = box.x + box.width - 40;

    // Dragged slowly: the drawer goes no further than the finger (Base UI starts it a few pixels
    // late), and the backdrop lightens with it, with no lag of its own.
    await touch("touchStart", start);
    for (let x = start - 5; x >= start - 60; x -= 5) {
      await touch("touchMove", x);
    }
    const during = await page.evaluate(() => {
      const popup = document.querySelector('[role="dialog"]')!;
      const backdrop = popup.parentElement!.previousElementSibling!;
      return {
        left: popup.getBoundingClientRect().left,
        lagging: backdrop
          .getAnimations()
          .map((animation) => (animation as CSSTransition).transitionProperty),
        opacity: Number(getComputedStyle(backdrop).opacity),
        // What Base UI sets as the finger goes: 0 open, 1 gone.
        progress: Number(
          (backdrop as HTMLElement).style.getPropertyValue("--drawer-swipe-progress"),
        ),
      };
    });
    expect(-during.left).toBeGreaterThan(0);
    expect(-during.left).toBeLessThanOrEqual(60 + 1);
    expect(during.lagging).toEqual([]);
    expect(during.progress).toBeGreaterThan(0);
    expect(during.opacity).toBeCloseTo(1 - during.progress, 2);
    // Let go there, slowly: it stays.
    await page.waitForTimeout(150);
    await touch("touchEnd");
    await still(page);
    await expect(drawer).toBeVisible();

    // Flicked away: the drawer goes on the way it went, in its own time, and its backdrop fades out
    // rather than vanish.
    await page.evaluate(() => {
      const popup = document.querySelector('[role="dialog"]')!;
      const backdrop = popup.parentElement!.previousElementSibling!;
      const frames: { at: number; ending: boolean; left: number; opacity: number }[] = [];
      const begin = performance.now();
      (window as unknown as { e2eFlick: Promise<Flick> }).e2eFlick = new Promise((resolve) => {
        const step = () => {
          // Base UI removes it once the transitions of the drawer have ended.
          if (!backdrop.isConnected) {
            resolve({ frames, gone: performance.now() - begin });
            return;
          }
          frames.push({
            at: performance.now() - begin,
            ending: popup.hasAttribute("data-ending-style"),
            left: popup.getBoundingClientRect().left,
            opacity: Number(getComputedStyle(backdrop).opacity),
          });
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    });
    await touch("touchStart", start);
    for (let x = start - 60; x >= 10; x -= 60) {
      await touch("touchMove", x);
    }
    await touch("touchEnd");
    const { frames, gone } = await page.evaluate(
      () => (window as unknown as { e2eFlick: Promise<Flick> }).e2eFlick,
    );
    const ending = frames.filter((frame) => frame.ending);
    expect(ending.length, "it played an exit").toBeGreaterThan(0);
    // As long as the exit of its backdrop (100 ms), with a frame of slack.
    expect(gone - ending[0]!.at).toBeGreaterThanOrEqual(100 - 20);
    expect(ending.at(-1)!.opacity).toBeLessThan(ending[0]!.opacity);
    // Never back towards the finger, and out of the screen at the end.
    for (const [index, frame] of ending.entries()) {
      expect(frame.left, `frame ${index}`).toBeLessThanOrEqual(
        (ending[index - 1] ?? frame).left + 0.5,
      );
    }
    expect(ending.at(-1)!.left).toBeLessThan(-box.width + 20);
    await expect(drawer).toHaveCount(0);
  });
});

test.describe("with the motion reduced", () => {
  test.use({ reducedMotion: "reduce" });

  for (const opener of OPENERS) {
    test.describe("", whereItApplies(opener), () => {
      test(`moves nothing as ${opener.name} comes in: a fade at most`, async ({
        page,
        paths,
        openConsole,
      }) => {
        await openConsole(opener.path(paths));
        const { moved, lasted } = await entrance(page, opener);
        expect(moved, "it does not move").toBeLessThanOrEqual(0.5);
        expect(lasted).toBeLessThanOrEqual(150 + 50);
      });
    });
  }

  test("turns no spinner, even for a run that runs", async ({ page, paths, openConsole }) => {
    await openConsole(paths.run(RUN.running));
    const turning = await page.evaluate(() =>
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations === Infinity)
        .map((animation) => (animation as CSSAnimation).animationName),
    );
    expect(turning).toEqual([]);
  });
});

/** The endless animations of the page, by name. */
const looping = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter(
        (animation) =>
          animation.playState === "running" &&
          animation.effect?.getComputedTiming().iterations === Infinity,
      )
      .map((animation) => (animation as CSSAnimation).animationName ?? "transition"),
  );

test("loops nothing at rest, but the one spinner of a run that runs", async ({
  page,
  paths,
  openConsole,
}) => {
  // Runs that run are on these pages; only what is polled may turn, and none is at rest.
  for (const path of [paths.home, paths.environment("staging"), paths.runs()]) {
    await openConsole(path);
    expect(await looping(page), path).toEqual([]);
  }
  await openConsole(paths.run(RUN.running));
  expect((await looping(page)).length).toBeGreaterThan(0);
  expect((await looping(page)).length).toBeLessThanOrEqual(2);
});

interface Shift {
  /** The layout shifts of the page since it started to load (no input), summed as CLS does. */
  value: number;
  /** What moved, for the message of a failure: each element and how far, in px. */
  moved: string[];
}

const shifted = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<Shift>((resolve) => {
        interface Entry extends PerformanceEntry {
          value: number;
          hadRecentInput: boolean;
          sources: { node: Node | null; previousRect: DOMRect; currentRect: DOMRect }[];
        }
        const describe = (node: Node | null) => {
          if (!(node instanceof Element)) {
            return node?.nodeName ?? "a removed node";
          }
          const text = (node.textContent ?? "").trim().slice(0, 40);
          return `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""} « ${text} »`;
        };
        new PerformanceObserver((list, observer) => {
          observer.disconnect();
          const entries = (list.getEntries() as Entry[]).filter((entry) => !entry.hadRecentInput);
          resolve({
            value: entries.reduce((sum, entry) => sum + entry.value, 0),
            moved: entries.flatMap((entry) =>
              entry.sources.map(
                ({ node, previousRect, currentRect }) =>
                  `${describe(node)}: ${Math.round(currentRect.top - previousRect.top)} px down, ${Math.round(currentRect.height - previousRect.height)} px taller (${entry.value.toFixed(3)})`,
              ),
            ),
          });
        }).observe({ type: "layout-shift", buffered: true });
        // No shift at all: the observer is never called.
        setTimeout(() => resolve({ value: 0, moved: [] }), 300);
      }),
  );

const LOADS = [
  ["the home page", (paths: Paths) => paths.home],
  ["the page of a project", (paths: Paths) => paths.shop],
  ["the overview", (paths: Paths) => paths.environment("staging")],
  ["the runs", (paths: Paths) => paths.runs()],
  ["the page of a run", (paths: Paths) => paths.run(RUN.failed)],
] as const;

for (const [name, path] of LOADS) {
  test(`shifts ${name} less than a tenth as it loads (a good CLS)`, async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(path(paths), { until: "networkidle" });
    const { value, moved } = await shifted(page);
    expect(value, moved.join("\n")).toBeLessThan(0.1);
  });
}

// At 1440 and 768 px.
test.describe("", AT_1440_AND_768, () => {
  test("shifts a failed run less than a twentieth on a cold load, its values drawn as text until their editor comes", async ({
    page,
    paths,
    openConsole,
  }) => {
    // A context of its own: nothing cached, the fonts included. The code of the editor comes after
    // the run and its step, as on a slow network: their text stands in for it until then.
    await page.route(/\/code-view-editor-[\w-]+\.js$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.continue();
    });
    await openConsole(paths.run(RUN.failed), { until: "networkidle" });
    const values = page.getByRole("button", { name: "Copier la valeur" });
    await expect(values.first()).toBeVisible();
    // Every value in its editor.
    await expect
      .poll(async () => (await page.locator(".cm-editor").count()) - (await values.count()))
      .toBe(0);
    await still(page);
    const { value, moved } = await shifted(page);
    expect(value, moved.join("\n")).toBeLessThan(0.05);
  });
});

test("pushes no row when new runs come in live, and marks them once shown", async ({
  page,
  fixture,
  openConsole,
}, testInfo) => {
  const live = fixture.live[testInfo.project.name]!;
  // The runs it adds would stay on this scope for the next test that reads it: reset around.
  await cleaning(
    () => request("POST", `${live.control}/reset`),
    async () => {
      await openConsole(`/projects/${live.projectId}/environments/${live.environmentId}/runs`, {
        preferences: { live: 2 },
      });
      const first = page.locator("[data-run]").first();
      const before = (await first.boundingBox())!.y;
      const id = await first.getAttribute("data-run");
      // What shifts from now on, the loading of the page left out.
      await page.evaluate(() => {
        const state = window as unknown as { e2eShift: number };
        state.e2eShift = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            state.e2eShift += (entry as unknown as { value: number }).value;
          }
        }).observe({ type: "layout-shift" });
      });
      await request("POST", `${live.control}/runs`);

      const pill = page.getByRole("button", { name: /nouveaux? runs? : l/ });
      await expect(pill).toBeVisible({ timeout: 6000 });
      expect((await first.boundingBox())!.y).toBeCloseTo(before, 0);
      await expect(page.locator("[data-run]").first()).toHaveAttribute("data-run", id!);
      const shift = await page.evaluate(() => (window as unknown as { e2eShift: number }).e2eShift);
      expect(shift).toBe(0);

      await pressWhereItIs(page, pill);
      await expect(page.locator("[data-run]").first()).not.toHaveAttribute("data-run", id!);
    },
  );
});
