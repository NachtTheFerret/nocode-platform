import { type Locator, type Page } from "@playwright/test";

import { FIRST_ORDER, RUN, STEP } from "#fixtures/data";
import { SHOP } from "#fixtures/environments";
import { measureContrast } from "#tests/contrast";
import { expect, type Paths, settled, still, test } from "#tests/fixtures";
import { expectLayout } from "#tests/layout-checks";
import { PAGE_NAMES, type PageName, PAGES } from "#tests/pages";
import { where } from "#tests/projects";

// Every page of the console, over the fixed data, at the width of each project (phone, tablets,
// the iPad of WebKit, desktop, and the desktop of Firefox), and at the widths around them: no page wider than its screen, no word broken between
// two letters, no scroller where none is declared, targets of 24 px (44 px on touch); in the large
// text too; text that reads at 4.5:1 in both themes; dialogs and popups within the screen.

/** The projects that take the checks of a desktop: Chromium, and Firefox at the same width. */
const DESKTOPS = ["desktop", "desktop-firefox"];
/** The project is `owner`, or a desktop of another engine when `owner` is the desktop. */
const is = (owner: string, project: string) =>
  owner === "desktop" ? DESKTOPS.includes(project) : project === owner;

/** The details of a describe whose tests are for `owners` alone (`where`, tests/projects.ts). */
const owners = (...names: string[]) => where(({ name }) => names.some((owner) => is(owner, name)));
/** The projects named, without the desktop of Firefox along. */
const exactly = (projects: string[]) => where(({ name }) => projects.includes(name));

for (const name of PAGE_NAMES) {
  const path = PAGES[name];
  test(`${name} fits the screen`, async ({ page, paths, openConsole }) => {
    await openConsole(path(paths));
    await expectLayout(page);
  });

  test.describe("", owners("phone", "desktop"), () => {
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

// The panel of a row, over the rows of its table, opened by a click or a tap: a row of the page,
// and a new one with its defaults said.
const ROW_PANELS = [
  {
    name: "the panel of a row",
    button: `Ouvrir la ligne ${FIRST_ORDER}`,
    title: `Ligne ${FIRST_ORDER}`,
  },
  {
    name: "the panel of a new row",
    button: "Ajouter une ligne",
    title: "Nouvelle ligne de orders",
  },
];

for (const { name, button, title } of ROW_PANELS) {
  test(`${name} fits the screen`, async ({ page, paths, openConsole }) => {
    await openConsole(paths.fluxDatabase("?table=orders"));
    const control = page.getByRole("button", { name: button });
    await (test.info().project.use.hasTouch ? control.tap() : control.click());
    await expect(page.getByRole("region", { name: title })).toBeVisible();
    await still(page);
    await expectLayout(page);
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
  test.describe(`at ${width} px`, owners(owner), () => {
    test.use({ viewport: { width, height } });
    for (const name of PAGE_NAMES) {
      test(`${name} fits the screen`, async ({ page, paths, openConsole }) => {
        await openConsole(PAGES[name](paths));
        await expectLayout(page);
      });
    }
  });
}

// Every page of the console is one column beside the sidebar, centred once the screen is wider
// than it: from page to page, nothing moves sideways. The pages to read (the settings, a page not
// found) and the guided pages (a new project, its settings, the settings of an environment) are a
// narrower column, centred too. The bar above spans the page, however wide: its crumbs at its left
// edge, what acts at its right edge, both 1.5rem in; a page with nothing above it has no crumbs,
// its heading names it.
const NARROW: PageName[] = [
  "settings",
  "page not found",
  "new project",
  "project settings",
  "project editor settings",
  "project repository settings",
  "environment settings",
];

/** The pages with nothing above them: no crumbs. */
const LONE: PageName[] = ["home", "settings", "page not found"];

/**
 * The boxes of the frame of the page shown: its column, the sidebar, its first crumb (none on a
 * lone page), its heading and the last item of its bar; and the rem.
 */
const frameOf = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main")!;
    const h1 = main.querySelector("h1")!;
    // What holds the heading: the body of the page, or what lays it out beside a pane.
    const column = [...main.children].find((child) => child.contains(h1))!;
    const box = (element: Element) => element.getBoundingClientRect().toJSON() as DOMRect;
    const crumb = main.querySelector('nav[aria-label="Fil d\'Ariane"] li');
    return {
      main: box(main),
      column: box(column),
      sidebar: box(document.querySelector('nav[aria-label="Navigation"]')!),
      crumb: crumb && box(crumb),
      heading: box(h1),
      last: box(main.querySelector("header > div")!.lastElementChild!),
      rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    };
  });

type Frame = Awaited<ReturnType<typeof frameOf>>;

/** The frame of the home page by project and width, the same for every test of a worker. */
const homeFrames = new Map<string, Frame>();

/** The frame of the home page under `key`: measured by `openHome` the first time it is asked. */
async function homeFrame(page: Page, key: string, openHome: () => Promise<void>) {
  let frame = homeFrames.get(key);
  if (frame === undefined) {
    await openHome();
    frame = await frameOf(page);
    homeFrames.set(key, frame);
  }
  return frame;
}

for (const width of [1920, 1440]) {
  test.describe(`at ${width} px, the frame of a page`, owners("desktop"), () => {
    test.use({ viewport: { width, height: 1080 } });
    for (const name of PAGE_NAMES) {
      const narrow = NARROW.includes(name);
      test(
        narrow
          ? `centres ${name} in a narrow column beside the sidebar, its bar across the page`
          : `starts ${name} where the home page starts, its bar across the page`,
        async ({ page, paths, openConsole, projectName }) => {
          await openConsole(PAGES[name](paths));
          const frame = await frameOf(page);
          expect(frame.main.left).toBeGreaterThanOrEqual(frame.sidebar.right - 0.5);
          if (LONE.includes(name)) {
            expect(frame.crumb, "no crumbs").toBeNull();
          } else {
            expect(
              Math.abs(frame.crumb!.left - frame.main.left - 1.5 * frame.rem),
              "crumbs at the left edge of the page",
            ).toBeLessThanOrEqual(0.5);
          }
          expect(
            Math.abs(frame.main.right - frame.last.right - 1.5 * frame.rem),
            "what acts at the right edge of the page",
          ).toBeLessThanOrEqual(0.5);
          if (narrow) {
            const left = frame.column.left - frame.main.left;
            const right = frame.main.right - frame.column.right;
            expect(left, "a column narrower than the page").toBeGreaterThan(100);
            expect(Math.abs(left - right), "as much room on each side").toBeLessThanOrEqual(1);
          } else {
            // Once the page is measured: the home page is opened only when no test of the worker
            // has measured it yet, and never for a narrow page.
            const home = await homeFrame(page, `${projectName} at ${width} px`, () =>
              openConsole(paths.home),
            );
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
test.describe("", owners("desktop"), () => {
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

// At 1440 px.
test.describe("", owners("desktop"), () => {
  test("sets the cards of the projects three to a row on the home page of a desktop", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.home);
    const grids = await page.locator("main ul:has(> li > div > :is(h2, h3))").evaluateAll((lists) =>
      lists.map((list) => ({
        columns: getComputedStyle(list).gridTemplateColumns.split(" ").length,
        widths: [...list.children].map((card) => card.getBoundingClientRect().width),
      })),
    );
    // A group of one card, the projects of none: each grid three to a row, a lone card its width.
    expect(grids.length).toBeGreaterThanOrEqual(2);
    for (const grid of grids) {
      expect(grid.columns).toBe(3);
      expect(new Set(grid.widths.map(Math.round)).size).toBe(1);
    }
    // 20rem at least each: 300 px at the console's text of 15 px.
    const rem = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    expect(Math.min(...grids.flatMap((grid) => grid.widths))).toBeGreaterThanOrEqual(20 * rem);
  });
});

/** The pages whose palette is read at 320 px. */
const PALETTE_PAGES: PageName[] = ["home", "overview", "runs", "failed run"];

test.describe("at 320 px, the field of the palette", owners("phone"), () => {
  test.use({ viewport: { width: 320, height: 640 } });
  for (const name of PALETTE_PAGES) {
    test(`shows its whole placeholder on the ${name} page`, async ({
      page,
      paths,
      openConsole,
    }) => {
      await openConsole(PAGES[name](paths));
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

/** A menu or a popover of the console: where it is, how it opens, and what a click acts on next. */
interface Popup {
  name: string;
  path: (paths: Paths) => string;
  /** The widths it shows at; every width when absent. */
  applies?: (width: number) => boolean;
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
    applies: (width) => width >= 768,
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
  // Turned: a phone held sideways.
  test.describe("", turned ? owners("phone") : {}, () => {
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

      // The menus and the popovers of the list.
      for (const { name, path, applies, trigger, popup } of POPUPS) {
        if (path(paths) !== paths.runs() || (applies !== undefined && !applies(width))) {
          continue;
        }
        await trigger(page).click();
        await expect(popup(page), name).toBeVisible();
        await expectWithin(page, name);
        await page.keyboard.press("Escape");
        await expect(popup(page), name).toHaveCount(0);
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
      await openConsole(paths.projectSettings);

      await page.getByRole("button", { name: "Supprimer le projet…" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible();
      await expectWithin(page, "the first step");
      await expect(
        dialog.getByRole("button", { name: `Je veux supprimer ${SHOP.name}` }),
      ).toBeInViewport();
      await dialog.getByRole("button", { name: `Je veux supprimer ${SHOP.name}` }).click();
      await expect(dialog.getByRole("textbox", { name: "Nom du projet" })).toBeFocused();
      await expectWithin(page, "the second step");
      await expect(dialog.getByRole("button", { name: `Supprimer ${SHOP.name}` })).toBeInViewport();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Supprimer le projet…" })).toBeFocused();
    });
  });
}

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
test.describe("a menu or a popover open as the page scrolls", owners("desktop", "ipad"), () => {
  for (const { by, on, scroll } of SCROLLS) {
    test.describe(`by ${by}`, exactly(on), () => {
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
