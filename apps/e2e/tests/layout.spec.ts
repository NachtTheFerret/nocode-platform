import { type Page } from "@playwright/test";

import { RUN, STEP, SYNC } from "#fixtures/data";
import { measureContrast } from "#tests/contrast";
import { expect, type Paths, settled, test } from "#tests/fixtures";
import { expectLayout } from "#tests/layout-checks";

// Every page of the console, over the fixed data, at the width of each project (phone, tablets,
// the iPad of WebKit, desktop, and the desktop of Firefox), and at the widths around them: no page wider than its screen, no word broken between
// two letters, no scroller where none is declared, targets of 24 px (44 px on touch); in the large
// text too; text that reads at 4.5:1 in both themes; dialogs and popups within the screen.

const PAGES: { name: string; path: (paths: Paths) => string }[] = [
  { name: "home", path: (paths) => paths.home },
  { name: "settings", path: (paths) => paths.settings },
  { name: "project", path: (paths) => paths.shop },
  { name: "project with long names", path: (paths) => paths.long },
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
// pages to read (the settings, a page not found) are a narrower column, centred too.
const NARROW = ["settings", "page not found"];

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
  test("sets the cards of three projects two to a row on the home page of a desktop", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.home);
    const tops = await page
      .locator("main li:has(> h2)")
      .evaluateAll((cards) => cards.map((card) => Math.round(card.getBoundingClientRect().top)));
    expect(tops).toHaveLength(3);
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
    [...document.querySelectorAll('[role="dialog"], [role="menu"], [data-side]')]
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
      await expect(page.getByRole("combobox")).toHaveCount(0);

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
  });
}
