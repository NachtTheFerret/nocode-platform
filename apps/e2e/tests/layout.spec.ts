import { type Locator, type Page } from "@playwright/test";

import { RUN, STEP, SYNC } from "#fixtures/data";
import { measureContrast } from "#tests/contrast";
import { expect, type Paths, settled, still, test } from "#tests/fixtures";
import { expectLayout } from "#tests/layout-checks";

// Every page of the console, over the fixed data, at the width of each project (phone, tablets,
// the iPad of WebKit, desktop, and the desktop of Firefox), and at the widths around them: no page wider than its screen, no word broken between
// two letters, no scroller where none is declared, targets of 24 px (44 px on touch); in the large
// text too; text that reads at 4.5:1 in both themes; dialogs and popups within the screen.

const PAGES: { name: string; path: (paths: Paths) => string }[] = [
  { name: "home", path: (paths) => paths.home },
  { name: "new project", path: (paths) => paths.newProject },
  { name: "settings", path: (paths) => paths.settings },
  { name: "project", path: (paths) => paths.shop },
  { name: "project with long names", path: (paths) => paths.long },
  { name: "project settings", path: (paths) => paths.projectSettings },
  { name: "new environment", path: (paths) => paths.newEnvironment },
  { name: "environment settings", path: (paths) => paths.environmentSettings() },
  { name: "overview", path: (paths) => paths.environment("local") },
  { name: "overview with long names", path: (paths) => paths.longEnvironment },
  { name: "overview of revision 0", path: (paths) => paths.environment("old") },
  { name: "overview of a refused key", path: (paths) => paths.environment("production") },
  { name: "overview of a closed admin API", path: (paths) => paths.environment("closed") },
  { name: "overview of an unreadable answer", path: (paths) => paths.environment("garbage") },
  {
    name: "overview of an unreachable environment",
    path: (paths) => paths.environment("unreachable"),
  },
  { name: "workflows", path: (paths) => paths.workflows() },
  { name: "database", path: (paths) => paths.database() },
  { name: "flux", path: (paths) => paths.flux() },
  {
    name: "flux with a workflow chosen",
    path: (paths) => paths.flux("?sel=wf%3Ashipping%2Fship-order"),
  },
  { name: "flux as a list", path: (paths) => paths.flux("?view=list") },
  { name: "workflow", path: (paths) => paths.workflow() },
  { name: "api with its routes", path: (paths) => `${paths.fluxApplication()}?tab=routes` },
  {
    name: "runs of revision 3, filtered",
    path: (paths) => paths.fluxRuns("?status=failed,completed&since=30j&sort=longest"),
  },
  {
    name: "documentation of a workflow",
    path: (paths) => `${paths.workflow("create-order")}?tab=documentation`,
  },
  { name: "workflow in the request", path: (paths) => paths.workflow("pay-order") },
  { name: "application", path: (paths) => paths.application() },
  { name: "application of a refused key", path: (paths) => paths.application("api", "production") },
  { name: "runs", path: (paths) => paths.runs() },
  { name: "runs with one chosen", path: (paths) => paths.runs({ run: RUN.failed }) },
  { name: "failed runs", path: (paths) => paths.runs({ status: "failed" }) },
  { name: "runs of a long slug", path: (paths) => paths.runs({ workflow: SYNC }) },
  { name: "failed run", path: (paths) => paths.run(RUN.failed) },
  { name: "failed step", path: (paths) => paths.run(RUN.failed, STEP.failed) },
  { name: "emission step", path: (paths) => paths.run(RUN.emitted, STEP.emission) },
  { name: "error with an address", path: (paths) => paths.run(RUN.syncFailed, STEP.syncFailed) },
  { name: "waiting run", path: (paths) => paths.run(RUN.waiting) },
  { name: "running run", path: (paths) => paths.run(RUN.running) },
  { name: "run of 250 steps", path: (paths) => paths.run(RUN.long) },
  { name: "truncated run", path: (paths) => paths.run(RUN.truncated) },
  { name: "run of revision 0", path: (paths) => paths.run(RUN.failed, undefined, "old") },
  { name: "page not found", path: () => "/nowhere" },
];

/** The projects that take the checks of a desktop: Chromium, and Firefox at the same width. */
const DESKTOPS = ["desktop", "desktop-firefox"];
/** The project is `owner`, or a desktop of another engine when `owner` is the desktop. */
const is = (owner: string, project: string) =>
  owner === "desktop" ? DESKTOPS.includes(project) : project === owner;

/**
 * Skips the tests of the describe it is called in unless the project is one of `owners`, before
 * their page is made: a skip in their body comes after it.
 */
const only = (reason: string, ...owners: string[]) =>
  test.skip(({ projectName }) => !owners.some((owner) => is(owner, projectName)), reason);

for (const { name, path } of PAGES) {
  test(`${name} fits the screen`, async ({ page, paths, openConsole }) => {
    await openConsole(path(paths));
    await expectLayout(page);
  });

  test.describe(() => {
    only("on a phone and a desktop", "phone", "desktop");

    // The largest text the settings give, on the smallest screen and on a desktop.
    test(`${name} fits the screen in the large text`, async ({ page, paths, openConsole }) => {
      await openConsole(path(paths), { preferences: { textSize: "large" } });
      await expectLayout(page);
    });

    test(`${name} reads in both themes`, async ({ page, paths, openConsole }) => {
      for (const theme of ["dark", "light"] as const) {
        await openConsole(path(paths), { preferences: { theme } });
        expect(await measureContrast(page), theme).toEqual([]);
      }
    });
  });
}

// The widths beside those of the projects: the smallest phones (WCAG 1.4.10 reflows at 320 px),
// a laptop, and a wide screen.
const WIDTHS = [
  { project: "phone", width: 360, height: 740 },
  { project: "phone", width: 320, height: 640 },
  { project: "desktop", width: 1280, height: 800 },
  { project: "desktop", width: 1920, height: 1080 },
];

for (const { project: owner, width, height } of WIDTHS) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height } });
    only(`with the ${owner}`, owner);
    for (const { name, path } of PAGES) {
      test(`${name} fits the screen`, async ({ page, paths, openConsole }) => {
        await openConsole(path(paths));
        await expectLayout(page);
      });
    }
  });
}

// Every page of the console is one column beside the sidebar, centred once the screen is wider
// than it: from page to page, nothing moves sideways, and the crumbs start over the heading. The
// pages to read (the settings, a page not found) and the guided pages (a new project, its
// settings, a new environment, its settings) are a narrower column, centred too.
const NARROW = [
  "settings",
  "page not found",
  "new project",
  "project settings",
  "new environment",
  "environment settings",
];

/** The boxes of the frame of the page shown: its column, the sidebar, its first crumb, its heading. */
const frameOf = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    const h1 = main.querySelector("h1")!;
    // What holds the heading: the body of the page, or what lays it out beside a pane.
    const column = [...main.children].find((child) => child.contains(h1))!;
    const box = (element: Element) => element.getBoundingClientRect().toJSON() as DOMRect;
    return {
      main: box(main),
      column: box(column),
      sidebar: box(document.querySelector('nav[aria-label="Navigation"]')!),
      crumb: box(main.querySelector('nav[aria-label="Fil d\'Ariane"] li')!),
      heading: box(h1),
    };
  });

for (const width of [1920, 1440]) {
  test.describe(`at ${width} px, the frame of a page`, () => {
    test.use({ viewport: { width, height: 1080 } });
    only("with the desktop", "desktop");
    for (const { name, path } of PAGES) {
      const narrow = NARROW.includes(name);
      test(
        narrow
          ? `centres ${name} in a narrow column beside the sidebar, the crumbs over its heading`
          : `starts ${name} where the home page starts, the crumbs over its heading`,
        async ({ page, paths, openConsole }) => {
          await openConsole(paths.home);
          const home = await frameOf(page);
          await openConsole(path(paths));
          const frame = await frameOf(page);
          expect(frame.main.left).toBeGreaterThanOrEqual(frame.sidebar.right - 0.5);
          expect(
            Math.abs(frame.crumb.left - frame.heading.left),
            "crumbs over the heading",
          ).toBeLessThanOrEqual(0.5);
          if (narrow) {
            const left = frame.column.left - frame.main.left;
            const right = frame.main.right - frame.column.right;
            expect(left, "a column narrower than the page").toBeGreaterThan(100);
            expect(Math.abs(left - right), "as much room on each side").toBeLessThanOrEqual(1);
          } else {
            expect(
              Math.abs(frame.heading.left - home.heading.left),
              "the left edge of the home page",
            ).toBeLessThanOrEqual(0.5);
            expect(Math.abs(frame.column.left - home.column.left)).toBeLessThanOrEqual(0.5);
            expect(Math.abs(frame.column.right - home.column.right)).toBeLessThanOrEqual(0.5);
          }
        },
      );
    }
  });
}

// The pane of a chosen run is a block of the column: where the column is narrower than the page,
// it ends short of the right edge, and closes its own side there.
test.describe(() => {
  only("with the desktop", "desktop");
  for (const sidebar of ["open", "closed"] as const) {
    test(`closes the pane of a run on its right at 1920 px, the sidebar ${sidebar}: against the right edge of the page, or with a border`, async ({
      page,
      paths,
      openConsole,
    }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await openConsole(paths.runs({ run: RUN.failed }), { preferences: { sidebar } });
      const pane = page.getByRole("complementary", { name: "Le run choisi" });
      await expect(pane).toBeVisible();
      const { short, border } = await pane.evaluate((aside) => ({
        short:
          document.querySelector("main")!.getBoundingClientRect().right -
          aside.getBoundingClientRect().right,
        border: Number.parseFloat(getComputedStyle(aside).borderRightWidth),
      }));
      if (short > 0.5) {
        expect(
          border,
          `its right side, ${Math.round(short)} px short of the edge`,
        ).toBeGreaterThanOrEqual(1);
      }
    });
  }
});

test.describe(() => {
  only("at 1440 px", "desktop");
  test("sets the cards of the projects two to a row on the home page of a desktop", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.home);
    const tops = await page
      .locator("main li:has(> h2)")
      .evaluateAll((cards) => cards.map((card) => Math.round(card.getBoundingClientRect().top)));
    expect(tops.length).toBeGreaterThanOrEqual(3);
    expect(tops[1], "the second card beside the first").toBe(tops[0]);
    expect(tops[2], "the third under them").toBeGreaterThan(tops[0]!);
  });
});

test.describe("at 320 px, the field of the palette", () => {
  test.use({ viewport: { width: 320, height: 640 } });
  only("with the phone", "phone");
  for (const { name, path } of PAGES.filter((candidate) =>
    ["home", "overview", "runs", "failed run"].includes(candidate.name),
  )) {
    test(`shows its whole placeholder on the ${name} page`, async ({
      page,
      paths,
      openConsole,
    }) => {
      await openConsole(path(paths));
      await page.keyboard.press("Control+k");
      const field = page.getByRole("combobox");
      await expect(field).toBeFocused();
      const { placeholder, shown, text, room, overflow } = await field.evaluate(
        (input: HTMLInputElement) => {
          const style = getComputedStyle(input);
          const context = document.createElement("canvas").getContext("2d")!;
          context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          context.letterSpacing = style.letterSpacing;
          // What the viewer reads: the placeholder drawn over the field.
          const over = input.nextElementSibling as HTMLElement;
          return {
            placeholder: input.placeholder,
            shown: over.checkVisibility() ? over.textContent : null,
            text: context.measureText(input.placeholder).width,
            room:
              input.clientWidth -
              Number.parseFloat(style.paddingLeft) -
              Number.parseFloat(style.paddingRight),
            overflow: getComputedStyle(over).textOverflow,
          };
        },
      );
      expect(shown).toBe(placeholder);
      expect(text, `« ${placeholder} »`).toBeLessThanOrEqual(room);
      // Were it ever too long (a larger text), it ends with an ellipsis rather than a cut letter.
      expect(overflow).toBe("ellipsis");
    });
  }
});

/** The box of each dialog, menu and popup of the page within the screen, its close control too. */
async function expectWithin(page: Page, what: string) {
  const { width, height } = page.viewportSize()!;
  const boxes = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [data-side]',
      ),
    ]
      // The popup itself, not what it holds.
      .filter(
        (element, _, all) =>
          element.checkVisibility() &&
          !all.some((other) => other !== element && other.contains(element)),
      )
      .map((element) => {
        const { top, right, bottom, left } = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          role: element.getAttribute("role") ?? element.tagName.toLowerCase(),
          top,
          right,
          bottom,
          left,
          // Taller than its box: it scrolls inside, or something of it is out of reach.
          scrolls:
            /auto|scroll/.test(style.overflowY) || element.scrollHeight <= element.clientHeight + 1
              ? true
              : [...element.querySelectorAll("*")].some(
                  (inner) =>
                    /auto|scroll/.test(getComputedStyle(inner).overflowY) &&
                    inner.scrollHeight > inner.clientHeight,
                ),
        };
      }),
  );
  expect(boxes.length, `${what} shows`).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.left, `${what}: ${box.role}`).toBeGreaterThanOrEqual(-0.5);
    expect(box.top, `${what}: ${box.role}`).toBeGreaterThanOrEqual(-0.5);
    expect(box.right, `${what}: ${box.role}`).toBeLessThanOrEqual(width + 0.5);
    expect(box.bottom, `${what}: ${box.role}`).toBeLessThanOrEqual(height + 0.5);
    expect(box.scrolls, `${what}: ${box.role} scrolls what it cannot show`).toBe(true);
  }
}

for (const turned of [false, true]) {
  test.describe(() => {
    if (turned) {
      only("a phone held sideways", "phone");
    }
    test(`opens its dialogs and popups within the screen${turned ? ", the screen turned" : ""}`, async ({
      page,
      paths,
      openConsole,
    }) => {
      const size = page.viewportSize()!;
      if (turned) {
        await page.setViewportSize({ width: size.height, height: size.width });
      }
      const width = page.viewportSize()!.width;
      await openConsole(paths.runs());

      await page.keyboard.press("Control+k");
      await expect(page.getByRole("combobox")).toBeFocused();
      await expectWithin(page, "the palette");
      const close = page.getByRole("button", { name: "Fermer" });
      if (await close.count()) {
        await expect(close.first()).toBeInViewport();
      }
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog").getByRole("combobox")).toHaveCount(0);

      // The sheet of shortcuts.
      await page.keyboard.press("?");
      await expect(page.getByRole("dialog", { name: "Raccourcis clavier" })).toBeVisible();
      await expectWithin(page, "the shortcuts");
      await expect(
        page
          .getByRole("dialog", { name: "Raccourcis clavier" })
          .getByRole("button", { name: /Fermer/ }),
      ).toBeInViewport();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await page.getByRole("button", { name: /^Statut/ }).click();
      await expect(page.getByRole("menu")).toBeVisible();
      await expectWithin(page, "the menu of a filter");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);

      await page
        .getByRole("button", { name: /^Actions sur le run/ })
        .first()
        .click();
      await expect(page.getByRole("menu")).toBeVisible();
      await expectWithin(page, "the menu of a row");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);

      if (width >= 768) {
        await page.getByRole("button", { name: /^Colonnes/ }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await expectWithin(page, "the panel of the columns");
        await page.keyboard.press("Escape");
      }
      await settled(page);
    });

    test(`asks a deletion in two steps within the screen${turned ? ", the screen turned" : ""}`, async ({
      page,
      paths,
      openConsole,
    }) => {
      const size = page.viewportSize()!;
      if (turned) {
        await page.setViewportSize({ width: size.height, height: size.width });
      }
      await openConsole(paths.environmentSettings());

      await page.getByRole("button", { name: "Supprimer l'environnement…" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible();
      await expectWithin(page, "the first step");
      await expect(
        dialog.getByRole("button", { name: "Je veux supprimer Local" }),
      ).toBeInViewport();
      await dialog.getByRole("button", { name: "Je veux supprimer Local" }).click();
      await expect(dialog.getByRole("textbox", { name: "Nom de l'environnement" })).toBeFocused();
      await expectWithin(page, "the second step");
      await expect(dialog.getByRole("button", { name: "Supprimer Local" })).toBeInViewport();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Supprimer l'environnement…" })).toBeFocused();
    });
  });
}

/** A menu or a popover of the console: where it is, how it opens, and what a click acts on next. */
interface Popup {
  name: string;
  path: (paths: Paths) => string;
  trigger: (page: Page) => Locator;
  popup: (page: Page) => Locator;
  /** A click on a row of the page, and what shows it acted. */
  act: (page: Page) => Promise<void>;
}

const clickRun = async (page: Page) => {
  await page.getByRole("table", { name: "Runs" }).getByRole("row").nth(5).click();
  await expect(page).toHaveURL(/[?&]run=/);
};

const POPUPS: Popup[] = [
  {
    name: "the menu of a filter",
    path: (paths) => paths.runs(),
    trigger: (page) => page.getByRole("button", { name: /^Statut/ }),
    popup: (page) => page.getByRole("menu"),
    act: clickRun,
  },
  {
    name: "the menu of a row",
    path: (paths) => paths.runs(),
    trigger: (page) => page.getByRole("button", { name: /^Actions sur le run/ }).first(),
    popup: (page) => page.getByRole("menu"),
    act: clickRun,
  },
  {
    name: "the panel of the columns",
    path: (paths) => paths.runs(),
    trigger: (page) => page.getByRole("button", { name: /^Colonnes/ }),
    popup: (page) => page.getByRole("dialog"),
    act: clickRun,
  },
  {
    name: "the menu of a value",
    path: (paths) => paths.run(RUN.failed, STEP.failed),
    trigger: (page) => page.getByRole("button", { name: "Plus d'actions sur la valeur" }).first(),
    popup: (page) => page.getByRole("menu"),
    act: async (page) => {
      await page
        .getByRole("table", { name: "Étapes du run" })
        .getByRole("row")
        .filter({ hasText: STEP.undo })
        .first()
        .click();
      await expect(page.getByRole("heading", { level: 2, name: STEP.undo })).toBeVisible();
    },
  },
];

const scrollOf = (page: Page) => page.evaluate(() => window.scrollY);

/** A point of the page over neither the popup nor the sidebar: where a wheel scrolls the page. */
async function pointBeside(page: Page, popup: Locator) {
  const box = (await popup.boundingBox())!;
  const main = (await page.locator("main").boundingBox())!;
  const { height } = page.viewportSize()!;
  const x = main.x + 24;
  const y = [height - 24, 24].find(
    (candidate) =>
      x < box.x || x > box.x + box.width || candidate < box.y || candidate > box.y + box.height,
  );
  return { x, y: y ?? height - 24 };
}

/**
 * A page of a Chromium that draws its scroll bars, as on a desktop: Playwright hides them in a
 * headless one (`--hide-scrollbars`), and a describe cannot change how its worker launches it.
 */
const withScrollBars = test.extend({
  context: async ({ playwright, baseURL, viewport }, provide) => {
    const browser = await playwright.chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
    await provide(await browser.newContext({ baseURL, viewport }));
    await browser.close();
  },
});

/** How the viewer scrolls the page with a popup open, on the projects whose engine lets them. */
const SCROLLS: {
  by: string;
  on: string[];
  why: string;
  scroll: (page: Page, popup: Locator) => Promise<void>;
}[] = [
  {
    by: "the wheel",
    on: ["desktop", "desktop-firefox"],
    why: "WebKit mobile has no wheel",
    scroll: async (page, popup) => {
      const { x, y } = await pointBeside(page, popup);
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, 500);
    },
  },
  {
    by: "a key",
    on: ["desktop-firefox", "ipad"],
    why: "Chromium keeps the keys of a popup to it: they never scroll the page",
    scroll: (page) => page.keyboard.press("PageDown"),
  },
  {
    by: "the scroll bar",
    on: ["desktop"],
    why: "a scroll bar that a pointer presses: Chromium, which draws it here",
    scroll: async (page) => {
      const { inner, client } = await page.evaluate(() => ({
        inner: window.innerWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(inner - client, "a scroll bar the pointer presses").toBeGreaterThan(0);
      // On its track, low, under its thumb: the page goes down a screen.
      await page.mouse.move((inner + client) / 2, page.viewportSize()!.height - 40);
      await page.mouse.down();
      await page.mouse.up();
    },
  },
];

// A menu or a popover follows its trigger, and the page keeps its scroll bar while one is open (it
// is not modal): the viewer scrolling the page closes it, as it does a native select; else it went
// off the screen with its trigger, open behind its clear backdrop, and the next click, on a row say,
// only closed it. The page that moves by itself leaves it open (`web/runs-list.test.tsx`). A phone
// has no wheel, and the touch that starts a swipe closes it.
test.describe("a menu or a popover open as the page scrolls", () => {
  only("on a desktop and the iPad", "desktop", "ipad");

  for (const { by, on, why, scroll } of SCROLLS) {
    test.describe(`by ${by}`, () => {
      test.skip(({ projectName }) => !on.includes(projectName), why);
      (by === "the scroll bar" ? withScrollBars : test)(
        `closes when ${by} scrolls the page, and the next click acts`,
        async ({ page, paths, openConsole }) => {
          for (const { name, path, trigger, popup, act } of POPUPS) {
            await openConsole(path(paths));
            const room = await page.evaluate(
              () => document.documentElement.scrollHeight - window.innerHeight,
            );
            expect(room, `${name}: a page that scrolls`).toBeGreaterThan(100);
            await trigger(page).click();
            await expect(popup(page), name).toBeVisible();
            await still(page);
            await scroll(page, popup(page));
            await expect
              .poll(() => scrollOf(page), `${name}: the page scrolled`)
              .toBeGreaterThan(0);
            await expect(popup(page), `${name}: closed by the scroll`).toHaveCount(0);
            await act(page);
          }
        },
      );
    });
  }

  test("keeps a menu or a popover opened on a scrolled page open, by a click or the keyboard: neither it nor its first item scrolls the page", async ({
    page,
    paths,
    openConsole,
  }) => {
    for (const { name, path, trigger: triggerOf, popup } of [
      ...POPUPS,
      // The last row of the list, at the bottom of the screen: its menu opens over it.
      {
        ...POPUPS[1]!,
        name: "the menu of the last row",
        trigger: (page: Page) => page.getByRole("button", { name: /^Actions sur le run/ }).last(),
      },
    ]) {
      await openConsole(path(paths));
      const trigger = triggerOf(page);
      // As low in the screen as the page lets it, the page scrolled: a trigger at its top stays
      // in sight under the top of the screen.
      await trigger.evaluate((element) => {
        const { top, bottom } = element.getBoundingClientRect();
        const low = bottom - window.innerHeight + 24;
        window.scrollBy(0, low > 0 ? low : Math.min(top - 64, 120));
      });
      await still(page);
      const before = await scrollOf(page);
      expect(before, `${name}: a scrolled page`).toBeGreaterThan(0);

      await trigger.click();
      await expect(popup(page), `${name}, by a click`).toBeVisible();
      await still(page);
      expect(await scrollOf(page), `${name}, by a click`).toBe(before);
      await expect(popup(page), `${name}, by a click`).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(popup(page)).toHaveCount(0);

      await trigger.focus();
      await page.keyboard.press("Enter");
      await expect(popup(page), `${name}, by the keyboard`).toBeVisible();
      // Its first item has the focus.
      await expect
        .poll(() => popup(page).evaluate((element) => element.contains(document.activeElement)))
        .toBe(true);
      await still(page);
      expect(await scrollOf(page), `${name}, by the keyboard`).toBe(before);
      await expect(popup(page), `${name}, by the keyboard`).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(popup(page)).toHaveCount(0);
    }
  });

  test("keeps a menu open while its list scrolls inside it, or a scroller of the page scrolls", async ({
    page,
    paths,
    openConsole,
    projectName,
  }) => {
    // Short: the list of a filter scrolls inside its menu; at 1024 px and under, the table of the
    // runs scrolls sideways.
    await page.setViewportSize({ width: Math.min(page.viewportSize()!.width, 1024), height: 300 });
    await openConsole(paths.runs());
    const menu = page.getByRole("menu");

    await page.getByRole("button", { name: /^Statut/ }).click();
    await expect(menu).toBeVisible();
    await still(page);
    expect(
      await menu.evaluate((element) => element.scrollHeight > element.clientHeight),
      "a list that scrolls",
    ).toBe(true);
    if (projectName === "ipad") {
      await menu.evaluate((element) => element.scrollBy(0, 200));
    } else {
      const box = (await menu.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 200);
    }
    await expect.poll(() => menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await still(page);
    expect(await scrollOf(page), "the page stays").toBe(0);
    await expect(menu, "the menu of a filter, its list scrolled").toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    await page
      .getByRole("button", { name: /^Actions sur le run/ })
      .first()
      .click();
    await expect(menu).toBeVisible();
    const scrolled = await page.getByRole("table", { name: "Runs" }).evaluate((table) => {
      let scroller = table.parentElement;
      while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowX)) {
        scroller = scroller.parentElement;
      }
      scroller!.scrollBy(120, 0);
      return scroller!.scrollLeft;
    });
    expect(scrolled, "a table that scrolls sideways").toBeGreaterThan(0);
    await still(page);
    await expect(menu, "the menu of a row, its table scrolled sideways").toBeVisible();
  });
});
