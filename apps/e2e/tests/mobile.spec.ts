import { type Locator, type Page } from "@playwright/test";

import { RUN, STEP } from "#fixtures/data";
import { expect, settled, still, test } from "#tests/fixtures";
import { expectLayout } from "#tests/layout-checks";

// The console as a phone and a tablet use it, through the built app: the navigation in a drawer
// below 1024 px, the runs as cards below 768, the pane of a run over the list from 768 to 1279 and
// beside it from 1280, the page of a run on a phone. Each test runs where its layout applies.

const widthOf = (page: Page) => page.viewportSize()!.width;

/** The box of an element in the viewport. */
const box = (locator: Locator) =>
  locator.evaluate((element) => {
    const { top, right, bottom, left, width, height } = element.getBoundingClientRect();
    return { top, right, bottom, left, width, height };
  });

/**
 * A tap where the element is, as a finger does it: no scroll first. Playwright brings what it
 * taps into view, and the static place of a sticky header is the top of the page.
 */
async function tapWhereItIs(page: Page, locator: Locator) {
  const { left, top, width, height } = await box(locator);
  await page.touchscreen.tap(left + width / 2, top + height / 2);
}

/** A tap where the element is on a touch screen, a click with a mouse. */
async function tapOrClick(page: Page, locator: Locator) {
  if (test.info().project.use.hasTouch) {
    await tapWhereItIs(page, locator);
  } else {
    await locator.click();
  }
}

const holdsFocus = (locator: Locator) =>
  locator.evaluate((element) => element.contains(document.activeElement));

const focusedIsHeading = (page: Page) =>
  page.evaluate(() => document.activeElement === document.querySelector("main h1"));

test.describe("the navigation, below 1024 px", () => {
  test.skip(
    ({ viewport }) => viewport!.width >= 1024,
    "from 1024 px, the sidebar stays beside the page",
  );

  test("is a drawer opened from the header: modal, in the screen, it takes the focus and keeps Tab inside", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.environment("local"));
    await expect(page.getByRole("navigation", { name: "Navigation" })).toHaveCount(0);
    await page.getByRole("button", { name: "Ouvrir la navigation" }).tap();

    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer).toBeVisible();
    // Once it has slid in.
    await still(page);
    await expect(drawer).toHaveAttribute("aria-modal", "true");
    await expect.poll(() => holdsFocus(drawer)).toBe(true);
    const { left, right, top, bottom } = await box(drawer);
    const { width, height } = page.viewportSize()!;
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(width);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeLessThanOrEqual(height + 0.5);
    // Its project, the pages of its environment, its applications.
    await expect(drawer.getByRole("link", { name: "Vue du projet" })).toBeVisible();
    // Past its last control, the guard of Base UI hands the focus back to its first one at the
    // next frame. WebKit, whose Tab skips links as Safari does, gets there every third Tab.
    for (let stop = 0; stop < 25; stop++) {
      await page.keyboard.press("Tab");
      await expect.poll(() => holdsFocus(drawer), `Tab ${stop + 1} stays in the drawer`).toBe(true);
    }
  });

  test("closes on a link, the focus on the heading of the page it opens", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.home);
    await page.getByRole("button", { name: "Ouvrir la navigation" }).tap();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await drawer.getByRole("link", { name: "Runs" }).tap();

    await expect(page).toHaveURL(/\/runs$/);
    await expect(drawer).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
    await expect.poll(() => focusedIsHeading(page)).toBe(true);
  });

  test("closes on Escape and on a tap beside it, the focus back on its button, the page behind where it was", async ({
    page,
    paths,
    openConsole,
    browserName,
    isMobile,
  }) => {
    await openConsole(paths.environment("local"));
    const button = page.getByRole("button", { name: "Ouvrir la navigation" });
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    const heading = page.locator("main h1");
    await page.evaluate(() => window.scrollTo(0, 200));
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled).toBeGreaterThan(0);
    const top = (await box(heading)).top;

    await tapWhereItIs(page, button);
    await expect(drawer).toBeVisible();
    await still(page);
    const { right } = await box(drawer);
    const { width, height } = page.viewportSize()!;
    // A wheel over the backdrop moves nothing behind it. The lock of the scroll may pin the page
    // where it was (the scroll of the window then reads 0): what counts is where it is drawn.
    // Mobile WebKit has no wheel, and Playwright no finger that drags there: on an iPad, only the
    // place of the page is read.
    if (!(browserName === "webkit" && isMobile)) {
      await page.mouse.move((right + width) / 2, height / 2);
      await page.mouse.wheel(0, 600);
      await still(page);
    }
    expect((await box(heading)).top).toBeCloseTo(top, 0);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(button).toBeFocused();

    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);

    await tapWhereItIs(page, button);
    await expect(drawer).toBeVisible();
    await still(page);
    await page.touchscreen.tap((right + width) / 2, height / 2);
    await expect(drawer).toHaveCount(0);
    await expect(button).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  });

  test("shows everything whatever fold of the sidebar the viewer keeps, and no rail", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.home, { preferences: { sidebar: "closed" } });
    await expect(page.getByRole("dialog", { name: "Navigation" })).toHaveCount(0);
    expect(await box(page.locator("main"))).toMatchObject({ left: 0 });
    await page.getByRole("button", { name: "Ouvrir la navigation" }).tap();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer.getByRole("link", { name: "Vue du projet" })).toBeVisible();
    await expect(drawer.getByRole("link", { name: "Réglages", exact: true })).toHaveText(
      /Réglages/,
    );
  });

  test("gives way to the sidebar when the screen turns wide enough, and comes back as a button", async ({
    page,
    paths,
    openConsole,
  }) => {
    test.skip(widthOf(page) < 768, "a phone turned sideways stays under 1024 px");
    await openConsole(paths.runs());
    await page.getByRole("button", { name: "Ouvrir la navigation" }).tap();
    await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();

    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(page.getByRole("dialog", { name: "Navigation" })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Navigation" })).toBeVisible();
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(page.getByRole("navigation", { name: "Navigation" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Ouvrir la navigation" })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Navigation" })).toHaveCount(0);
  });
});

test.describe("the runs on a phone", () => {
  test.skip(({ viewport }) => viewport!.width >= 768, "from 768 px, the runs are a table");

  test("are cards, each a link to its run, and back from a run the list is where it was", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.runs());
    await expect(page.getByRole("table")).toHaveCount(0);
    const cards = page.getByRole("list", { name: "Runs" }).getByRole("link");
    await expect(cards.nth(20)).toBeVisible();
    const card = cards.nth(18);
    await card.scrollIntoViewIfNeeded();
    const href = await card.getAttribute("href");
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled).toBeGreaterThan(0);

    await card.tap();
    await expect(page).toHaveURL(href!);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/ · v[0-9]/);
    await page.goBack();
    await expect(cards.nth(18)).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(scrolled, -1);
  });

  test("hold their text in the middle of their height, level with their menu", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.runs());
    const cards = await page
      .getByRole("list", { name: "Runs" })
      .getByRole("listitem")
      .evaluateAll((items) =>
        items.slice(0, 10).map((item) => {
          const link = item.querySelector("a")!;
          const lines = [...link.children].map((line) => line.getBoundingClientRect());
          const text = {
            top: Math.min(...lines.map((line) => line.top)),
            bottom: Math.max(...lines.map((line) => line.bottom)),
          };
          const menu = item.querySelector("button")!.getBoundingClientRect();
          const card = link.getBoundingClientRect();
          return {
            card: { top: card.top, bottom: card.bottom },
            text: (text.top + text.bottom) / 2,
            menu: (menu.top + menu.bottom) / 2,
            above: text.top - card.top,
            below: card.bottom - text.bottom,
          };
        }),
      );
    expect(cards.length).toBeGreaterThan(0);
    for (const [index, { text, menu, above, below }] of cards.entries()) {
      expect(Math.abs(text - menu), `card ${index}: text and menu`).toBeLessThanOrEqual(2);
      expect(Math.abs(above - below), `card ${index}: room above and below`).toBeLessThanOrEqual(2);
    }
  });

  test("keep their page within the screen when the phone turns sideways and back", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.runs({ run: RUN.failed }));
    const portrait = page.viewportSize()!;
    await page.setViewportSize({ width: portrait.height, height: portrait.width });
    await settled(page);
    await expectLayout(page);
    await page.setViewportSize(portrait);
    await settled(page);
    await expectLayout(page);
  });
});

test.describe("the pane of a run, on a tablet", () => {
  test.skip(
    ({ viewport }) => viewport!.width < 768 || viewport!.width >= 1280,
    "the pane is over the list from 768 to 1279 px",
  );

  test("opens over the list at its right edge, from under the header to the bottom; moves to the next run; closes back on its row", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.runs());
    const table = page.getByRole("table");
    const before = await box(table);
    const rows = table.locator("[data-run]");
    const first = await rows.nth(0).getAttribute("data-run");
    const second = await rows.nth(1).getAttribute("data-run");
    await rows.nth(0).tap();

    const pane = page.getByRole("complementary", { name: "Le run choisi" });
    await expect(pane).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`run=${first}`));
    await still(page);
    const header = await box(page.locator("header").first());
    const { height } = page.viewportSize()!;
    // The right edge of the page, the gutter of its scroll bar left out.
    // (`scrollbar-gutter: stable` keeps it, under a touch screen of Chromium on a desktop).
    const width = await page.evaluate(() => document.body.getBoundingClientRect().right);
    const placed = await box(pane);
    expect(placed.right).toBeCloseTo(width, 0);
    expect(placed.top).toBeGreaterThanOrEqual(header.bottom - 0.5);
    expect(placed.bottom).toBeCloseTo(height, 0);
    expect((await box(table)).width).toBeCloseTo(before.width, 0);

    await pane.getByRole("button", { name: "Run suivant" }).tap();
    await expect(page).toHaveURL(new RegExp(`run=${second}`));
    await page.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(rows.nth(1)).toBeFocused();
  });

  test("starts under the header with long names and the large text", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(`${paths.longEnvironment}/runs`, { preferences: { textSize: "large" } });
    await page.locator("[data-run]").first().tap();
    const pane = page.getByRole("complementary", { name: "Le run choisi" });
    await expect(pane).toBeVisible();
    await still(page);
    const header = await box(page.locator("header").first());
    expect((await box(pane)).top).toBeGreaterThanOrEqual(header.bottom - 0.5);
    await expectLayout(page);
  });

  test("keeps the menus of the rows and the button of the columns in reach while the table scrolls sideways, columns pinned", async ({
    page,
    paths,
    openConsole,
  }) => {
    // Pinned columns are sticky cells, which slide over the others: never over these controls.
    await openConsole(paths.runs(), {
      preferences: { tables: { runs: { pinned: ["status", "workflow"] } } },
    });
    expect(
      await page
        .getByRole("columnheader", { name: "Statut" })
        .evaluate((cell) => getComputedStyle(cell).position),
    ).toBe("sticky");
    const scroller = page.locator(":has(> table)");
    const { scrollWidth, clientWidth } = await scroller.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    test.skip(scrollWidth <= clientWidth, "the table fits its card at this width");
    await scroller.evaluate((element) => {
      element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2;
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      widthOf(page),
    );
    // What the pointer reaches at the middle of each control is that control, not a cell over it.
    const reached = await page.evaluate(() => {
      const controls = [
        ...document.querySelectorAll<HTMLElement>('[data-run] button[aria-haspopup="menu"]'),
      ].slice(0, 8);
      const columns = [...document.querySelectorAll<HTMLElement>("button")].find(
        (button) => button.textContent?.trim() === "Colonnes",
      );
      return [...controls, ...(columns ? [columns] : [])].map((control) => {
        const rect = control.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return {
          control: control.getAttribute("aria-label") ?? control.textContent,
          reached: hit !== null && control.contains(hit),
        };
      });
    });
    expect(reached.length).toBeGreaterThan(1);
    expect(reached.filter((item) => !item.reached)).toEqual([]);
  });
});

test.describe("the pane of a run, from 1280 px", () => {
  test.skip(({ viewport }) => viewport!.width < 1280, "below 1280 px, the pane is over the list");

  test("sits beside the list under the header, as tall as the screen, with long names and the large text", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(`${paths.longEnvironment}/runs`, { preferences: { textSize: "large" } });
    // The box of the table, which scrolls it sideways under its own edge.
    const list = page.locator(":has(> table)");
    await page.locator("[data-run]").first().click();
    const pane = page.getByRole("complementary", { name: "Le run choisi" });
    await expect(pane).toBeVisible();
    await still(page);
    const header = await box(page.locator("header").first());
    const placed = await box(pane);
    expect(placed.top).toBeGreaterThanOrEqual(header.bottom - 0.5);
    expect(placed.left).toBeGreaterThanOrEqual((await box(list)).right - 0.5);
    expect(placed.bottom).toBeCloseTo(page.viewportSize()!.height, 0);
    await expectLayout(page);
  });

  test("leaves the table of the runs whole beside it from 1440 px; at 1280, it scrolls sideways, its first columns in sight", async ({
    page,
    paths,
    openConsole,
  }) => {
    const list = page.locator(":has(> table)");
    for (const width of [1440, 1536, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await openConsole(paths.runs({ run: RUN.failed }));
      await expect(page.getByRole("complementary", { name: "Le run choisi" })).toBeVisible();
      const { scrollWidth, clientWidth, right } = await list.evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        right: element.getBoundingClientRect().right,
      }));
      const whole = width >= 1440;
      if (whole) {
        expect(scrollWidth, `nothing to scroll at ${width} px`).toBeLessThanOrEqual(clientWidth);
      }
      const columns = [
        "Statut",
        "Workflow",
        "Démarré",
        "Durée",
        ...(whole ? ["Id", "Version"] : []),
      ];
      // The column of the menus is pinned to the right edge: what is in sight ends before it.
      for (const name of columns) {
        const header = await box(page.getByRole("columnheader", { name, exact: true }));
        expect(header.right, `${name} at ${width} px`).toBeLessThanOrEqual(right - 47.5);
      }
    }
  });
});

test.describe("the crumbs on a touch screen", () => {
  test("sit at the width of their names, the same gap on each side of every chevron, each link a tap area of 44 × 44 around its name", async ({
    page,
    paths,
    openConsole,
  }) => {
    test.skip(widthOf(page) >= 1280, "a touch screen");
    // « Local » and « Runs » are narrower than the 44 px of a target on a touch screen.
    await openConsole(paths.run(RUN.failed));
    const { gaps, taps } = await page
      .getByRole("navigation", { name: "Fil d'Ariane" })
      .evaluate((nav) => {
        const textOf = (element: Element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect();
        };
        const shown = (element: Element) => element.checkVisibility();
        // In the order of the line: each name, and each chevron between two of them. A crumb is
        // a name, or the switch of the environment (its segments, or its button on a phone).
        const parts = [...nav.querySelectorAll(":scope > ol > li")]
          .filter(shown)
          .flatMap((item) => [
            ...[...item.querySelectorAll(":scope > svg")]
              .filter(shown)
              .map((chevron) => ({ kind: "chevron", box: chevron.getBoundingClientRect() })),
            {
              kind: "name",
              box: (() => {
                const name = [
                  ...item.querySelectorAll(
                    ":scope > a, :scope > span, :scope > ul, :scope > button",
                  ),
                ].find(shown)!;
                return name.matches("a, span") ? textOf(name) : name.getBoundingClientRect();
              })(),
            },
          ]);
        const gaps: { at: number; gap: number }[] = [];
        for (const [index, part] of parts.entries()) {
          if (part.kind !== "chevron") {
            continue;
          }
          gaps.push(
            { at: index, gap: part.box.left - parts[index - 1]!.box.right },
            { at: index, gap: parts[index + 1]!.box.left - part.box.right },
          );
        }
        // What a finger reaches 21 px from the middle of a link, each way: the link itself.
        const taps = [...nav.querySelectorAll("a")].filter(shown).map((link) => {
          const { left, top, width, height } = link.getBoundingClientRect();
          const [x, y] = [left + width / 2, top + height / 2];
          const reached = [
            [x - 21, y],
            [x + 21, y],
            [x, y - 21],
            [x, y + 21],
          ].every(([pointX, pointY]) => link.contains(document.elementFromPoint(pointX!, pointY!)));
          return { name: link.textContent, width, reached };
        });
        return { gaps, taps };
      });
    expect(gaps.length, "a chevron between two crumbs").toBeGreaterThan(0);
    const smallest = Math.min(...gaps.map(({ gap }) => gap));
    for (const { at, gap } of gaps) {
      expect(gap - smallest, `around the chevron ${at}`).toBeLessThanOrEqual(1);
    }
    // Short names, narrower than a finger.
    expect(taps.filter((tap) => tap.width < 44).length).toBeGreaterThan(0);
    for (const { name, reached } of taps) {
      expect(reached, `« ${name} »`).toBe(true);
    }
  });

  test.describe("at 320 px", () => {
    test.use({ viewport: { width: 320, height: 640 } });

    test("leave the whole button of the navigation to a finger, beside a long name cut short", async ({
      page,
      paths,
      openConsole,
      hasTouch,
    }) => {
      test.skip(!hasTouch, "a touch screen");
      // The name of the project, cut to its narrowest beside the button: 44 px, or the 24 px of a
      // mouse where `calc-size()` is not known (WebKit), whose target sticks out 10 px each side.
      await openConsole(paths.longEnvironment);
      const missed = await page
        .getByRole("button", { name: "Ouvrir la navigation" })
        .evaluate((button) => {
          const { left, right, top, bottom } = button.getBoundingClientRect();
          const missed: string[] = [];
          for (let x = Math.ceil(left) + 0.5; x < right; x += 1) {
            const hit = document.elementFromPoint(x, (top + bottom) / 2);
            if (!button.contains(hit)) {
              missed.push(`${x}: ${hit?.textContent?.slice(0, 30)}`);
            }
          }
          return missed;
        });
      expect(missed, "the points of the button where a tap reaches something else").toEqual([]);
    });
  });
});

test.describe("the menu of a filter", () => {
  test("shows every status at once when the screen has room for them: nothing scrolls, the last one whole", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.runs());
    await tapOrClick(page, page.getByRole("button", { name: /^Statut/ }));
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await still(page);
    const { scrollHeight, clientHeight } = await menu.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    test.skip(
      (await box(menu)).top + scrollHeight > page.viewportSize()!.height - 8,
      "a screen too short for every status",
    );
    expect(scrollHeight, "nothing to scroll").toBeLessThanOrEqual(clientHeight + 1);
    const last = await box(menu.getByRole("menuitemradio").last());
    const within = await box(menu);
    expect(last.top).toBeGreaterThanOrEqual(within.top);
    expect(last.bottom).toBeLessThanOrEqual(within.bottom + 0.5);
    await expect(menu.getByRole("menuitemradio", { name: "Échoué" })).toBeInViewport({ ratio: 1 });
  });
});

test.describe("the sidebar on a touch screen", () => {
  test("says why the application of an environment does not answer in a few words under its name, whole, beside the page or in the drawer", async ({
    page,
    paths,
    openConsole,
    hasTouch,
  }) => {
    test.skip(!hasTouch || widthOf(page) >= 1280, "the sidebar of a touch screen");
    // Refused, closed, unreadable and unreachable: four environments of the shop, one API each. A
    // finger has no tooltip to read the rest with: the dashboard says it whole.
    const reasons: { reason: string | null; lines: number; cut: boolean; height: number }[] = [];
    for (const environment of ["production", "closed", "garbage", "unreachable"] as const) {
      await openConsole(paths.environment(environment));
      let sidebar = page.getByRole("navigation", { name: "Navigation" });
      if (widthOf(page) < 1024) {
        await page.getByRole("button", { name: "Ouvrir la navigation" }).tap();
        sidebar = page.getByRole("dialog", { name: "Navigation" });
        await expect(sidebar).toBeVisible();
        await still(page);
      }
      const applications = sidebar.getByRole("list", { name: /^Applications dans / });
      await expect(applications.locator("li span[aria-hidden]").last()).toBeVisible();
      reasons.push(
        ...(await applications.locator("li").evaluateAll((entries) =>
          entries.flatMap((entry) => {
            const reason = [...entry.querySelectorAll("span[aria-hidden]")].find(
              (span) => span.childElementCount === 0 && span.checkVisibility(),
            );
            if (!reason) {
              return [];
            }
            const range = document.createRange();
            range.selectNodeContents(reason);
            const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
            return [
              {
                reason: reason.textContent,
                lines: lines.size,
                cut: reason.scrollWidth > reason.clientWidth + 0.5,
                height: Math.round(entry.getBoundingClientRect().height),
              },
            ];
          }),
        )),
      );
    }
    expect(reasons.map(({ reason }) => reason ?? "").toSorted()).toEqual([
      "Admin fermée",
      "Clé refusée",
      "Injoignable",
      "Réponse illisible",
    ]);
    for (const { reason, lines, cut } of reasons) {
      expect({ lines, cut }, `« ${reason} »`).toEqual({ lines: 1, cut: false });
    }
    expect(new Set(reasons.map(({ height }) => height)).size, "rows of one height").toBe(1);
  });
});

test.describe("the header on a touch screen", () => {
  test("keeps its link buttons clear of its edges, a finger's 44 px around each", async ({
    page,
    paths,
    openConsole,
    hasTouch,
  }) => {
    test.skip(!hasTouch, "a touch screen");
    for (const [path, name] of [
      [paths.environment("local"), "Réglages de Local"],
      [paths.run(RUN.failed), "Dans la liste"],
    ] as const) {
      await openConsole(path);
      const link = page.locator("main header").getByRole("link", { name });
      const { height, above, below, reached } = await link.evaluate((element) => {
        const header = element.closest("header")!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
        const reaches = (dx: number, dy: number) =>
          element.contains(document.elementFromPoint(x + dx, y + dy));
        return {
          height: box.height,
          above: box.top - header.top,
          below: header.bottom - box.bottom,
          // 21 px from its middle every way: a target of 44 px, drawn or not.
          reached: [reaches(0, -21), reaches(0, 21), reaches(-21, 0), reaches(21, 0)],
        };
      });
      expect(height, `the box of « ${name} »`).toBeLessThanOrEqual(36);
      expect(
        Math.min(above, below),
        `« ${name} » from the edges of the bar`,
      ).toBeGreaterThanOrEqual(4);
      expect(reached, `the target of « ${name} »`).toEqual([true, true, true, true]);
    }
  });

  test("sets the heading of every page at one height", async ({
    page,
    paths,
    openConsole,
    hasTouch,
  }) => {
    test.skip(!hasTouch, "a touch screen, whose controls beside a heading are 44 px tall");
    const tops: Record<string, number> = {};
    for (const [name, path] of [
      ["home", paths.home],
      ["project", paths.shop],
      ["overview", paths.environment("local")],
      ["runs", paths.runs()],
      ["run", paths.run(RUN.failed)],
      ["settings", paths.settings],
      ["page not found", "/nowhere"],
    ] as const) {
      await openConsole(path);
      // The top of its first line of text, where the eye finds it.
      tops[name] = await page.locator("main h1").evaluate((heading) => {
        const box = heading.getBoundingClientRect();
        return (
          Math.round((box.top + Number.parseFloat(getComputedStyle(heading).paddingTop)) * 2) / 2
        );
      });
    }
    expect(new Set(Object.values(tops)).size, JSON.stringify(tops)).toBe(1);
  });
});

test.describe("the page of a run on a phone", () => {
  test.skip(({ viewport }) => viewport!.width >= 768, "a phone");

  test("opens the failed step from the timeline, its error in sight, its values wrapped, the page within the screen", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.run(RUN.failed));
    const timeline = page.getByRole("table", { name: "Étapes du run" });
    await timeline.getByRole("row").filter({ hasText: STEP.failed }).first().tap();
    await expect(page).toHaveURL(new RegExp(`step=${STEP.failed}`));
    await settled(page);
    await expect(page.getByRole("heading", { level: 2, name: STEP.failed })).toBeVisible();
    // Its values wrap their long lines from the start: nothing scrolls sideways on a phone.
    const editors = page.locator(".cm-editor");
    await expect(editors.first()).toBeVisible();
    for (const scroller of await page.locator(".cm-scroller").all()) {
      const { scrollWidth, clientWidth } = await scroller.evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }));
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1);
    }
    await expectLayout(page);
  });
});
