import { type Locator, type Page } from "@playwright/test";

import { RUN, STEP } from "#fixtures/data";
import { SHOP } from "#fixtures/environments";
import { expect, settled, still, test } from "#tests/fixtures";

// The console with the keyboard only, on a desktop: a whole task from the home page to the error
// of a step, the focus always shown (in forced colours too) and never under the sticky header.

test.skip(({ viewport }) => viewport!.width < 1280, "the keyboard of a desktop");

/** What has the focus, in words a failure can be read by. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) {
      return "the document";
    }
    const name =
      element.getAttribute("aria-label") ??
      (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 50);
    const role = element.getAttribute("role") ?? element.tagName.toLowerCase();
    return `${role} « ${name} »`;
  });

/** What `tabTo` looks for: the focused element matches `selector`, its text starts with `text`. */
interface Stop {
  selector: string;
  text?: string;
}

/** Presses Tab until the focused element is `stop`; fails after `most` presses. */
async function tabTo(page: Page, stop: Stop, most = 40) {
  for (let press = 0; press < most; press++) {
    await page.keyboard.press("Tab");
    const found = await page.evaluate(({ selector, text }) => {
      const element = document.activeElement;
      return (
        element !== null &&
        element.matches(selector) &&
        (text === undefined || (element.textContent ?? "").trim().startsWith(text))
      );
    }, stop);
    if (found) {
      return;
    }
  }
  throw new Error(
    `${most} Tab presses never reached ${JSON.stringify(stop)}; the focus is on ${await focused(page)}`,
  );
}

test("goes from the home page to the error of a failed step with the keyboard only", async ({
  page,
  paths,
  openConsole,
}) => {
  await openConsole(paths.home);
  // 1. The first Tab is a way past the sidebar, to the page.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Aller au contenu" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Projets" })).toBeFocused();

  // 2. The palette, to the runs of an environment; the heading of the page takes the focus.
  await page.keyboard.press("Control+k");
  // Its code may still be on its way: typing starts once it shows.
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.keyboard.type(`${SHOP.name} / Local › Runs`);
  await expect(page.getByRole("option", { name: `${SHOP.name} / Local › Runs` })).toHaveAttribute(
    "data-highlighted",
  );
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Runs" })).toBeFocused();
  await settled(page);

  // 3. The chips, then the one stop of the table; the arrows, and Space peeks the run.
  await tabTo(page, { selector: "button", text: "Statut" });
  await tabTo(page, { selector: "[data-run]" });
  const first = await page.evaluate(() => document.activeElement!.getAttribute("data-run"));
  await page.keyboard.press("ArrowDown");
  const second = await page.evaluate(() => document.activeElement!.getAttribute("data-run"));
  expect(second).not.toBe(first);
  await page.keyboard.press("Space");
  const pane = page.getByRole("complementary", { name: "Le run choisi" });
  await expect(pane).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`run=${second}`));

  // 4. Into the pane, and back to the row with Escape.
  await tabTo(page, { selector: "aside *" });
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(page.locator(`[data-run="${second}"]`)).toBeFocused();

  // 5. The failed run, from the palette, then its failed step from the timeline.
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.keyboard.type(RUN.failed);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/runs/${RUN.failed}`));
  // The run itself, not the list still shown while it loads, nor its loading heading: a Tab from
  // that heading, with nothing after it yet, would start over from the top of the page.
  await expect(page.getByRole("table", { name: "Étapes du run" })).toBeVisible();
  await settled(page);
  await tabTo(page, { selector: '[role="row"]', text: STEP.failed });
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`step=${STEP.failed}`));
  await expect(page.getByRole("heading", { level: 2, name: STEP.failed })).toBeVisible();

  // 6. Into a value shown in CodeMirror, and out of it again: no trap.
  await tabTo(page, { selector: ".cm-editor, .cm-editor *" }, 60);
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.closest(".cm-editor") ?? null)).toBe(
    null,
  );
  await page.keyboard.press("Shift+Tab");
  expect(await page.evaluate(() => document.activeElement?.closest(".cm-editor") !== null)).toBe(
    true,
  );

  // 7. Back to the list with g then r, from outside the editor.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  await expect(page.getByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
});

/**
 * The pixels around what has the focus differ from those of the same place without it: the
 * focus shows. `rect` covers the element and what its ring or its outline may paint around it.
 */
async function focusShows(page: Page) {
  const rect = await page.evaluate(() => {
    const element = document.activeElement!;
    // A link stretched over its card shows its focus on the card.
    const shown =
      element.matches("a") && getComputedStyle(element, "::after").position === "absolute"
        ? (element.closest("li, article, section") ?? element)
        : element;
    const { left, top, right, bottom } = shown.getBoundingClientRect();
    const pad = 6;
    const x = Math.max(0, left - pad);
    const y = Math.max(0, top - pad);
    return {
      x,
      y,
      width: Math.min(innerWidth, right + pad) - x,
      height: Math.min(innerHeight, bottom + pad) - y,
    };
  });
  if (rect.width <= 0 || rect.height <= 0) {
    return { shows: false, rect };
  }
  const withFocus = await page.screenshot({ clip: rect, animations: "disabled", caret: "hide" });
  const element = await page.evaluateHandle(() => document.activeElement as HTMLElement);
  await element.evaluate((node) => node.blur());
  const without = await page.screenshot({ clip: rect, animations: "disabled", caret: "hide" });
  // Back on it, as the keyboard left it: the next Tab goes on from there.
  await element.evaluate((node) => node.focus({ preventScroll: true }));
  return { shows: !withFocus.equals(without), rect };
}

const PAGES = [
  ["home", (paths: { home: string }) => paths.home],
  ["settings", (paths: { settings: string }) => paths.settings],
  ["project settings", (paths: { projectSettings: string }) => paths.projectSettings],
  [
    "environment settings",
    (paths: { environmentSettings: () => string }) => paths.environmentSettings(),
  ],
  ["overview", (paths: { environment: (name?: "local") => string }) => paths.environment("local")],
  ["workflows", (paths: { workflows: () => string }) => paths.workflows()],
  ["application", (paths: { application: () => string }) => paths.application()],
  ["flux", (paths: { flux: () => string }) => paths.flux()],
  ["workflow", (paths: { workflow: () => string }) => paths.workflow()],
  ["runs", (paths: { runs: () => string }) => paths.runs()],
  [
    "run",
    (paths: { run: (id: string, step?: string) => string }) => paths.run(RUN.failed, STEP.failed),
  ],
] as const;

for (const [name, path] of PAGES) {
  test(`shows where the focus is at each Tab of the ${name} page, never under the sticky header`, async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(path(paths as never));
    await page.locator("main h1").focus();
    const hidden: string[] = [];
    const unseen: string[] = [];
    let stops = 0;
    for (let press = 0; press < 30; press++) {
      await page.keyboard.press("Tab");
      // Out of the page (the document, or the sidebar again): its stops are over. In it, not
      // under the header: what the middle of the element shows is the element.
      const { inPage, under } = await page.evaluate(() => {
        const element = document.activeElement;
        if (!element?.closest("main")) {
          return { inPage: false, under: null };
        }
        const rect = element.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= innerHeight) {
          return { inPage: true, under: "out of the screen" };
        }
        const x = Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1);
        const y = Math.min(Math.max(rect.top + Math.min(rect.height / 2, 12), 0), innerHeight - 1);
        const hit = document.elementFromPoint(x, y);
        return {
          inPage: true,
          under:
            hit && (element.contains(hit) || hit.contains(element))
              ? null
              : `under ${hit?.tagName.toLowerCase()}.${String(hit?.className).slice(0, 40)}`,
        };
      });
      if (!inPage) {
        break;
      }
      stops += 1;
      if (under) {
        hidden.push(`${await focused(page)}: ${under}`);
      }
      if (!(await focusShows(page)).shows) {
        unseen.push(await focused(page));
      }
    }
    // A page whose controls Tab no longer reaches would pass the checks below with none.
    expect(stops, "Tab stops inside the page").toBeGreaterThan(0);
    expect(hidden, "focused, yet hidden").toEqual([]);
    expect(unseen, "focused, yet drawn as without the focus").toEqual([]);
  });
}

test("keeps the page where it is when a control of the sticky header takes the focus", async ({
  page,
  paths,
  openConsole,
}) => {
  await openConsole(paths.runs());
  await page.locator("[data-run]").nth(30).focus();
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  // As Tab or a tap would focus them: the browser brings what takes the focus into view.
  // The environment of the page, which opens the others: the e2e has more than the switch holds.
  for (const name of ["Environnement Local : changer d'environnement", "Relire maintenant"]) {
    await page.locator("header").getByRole("button", { name }).focus();
    expect(await page.evaluate(() => window.scrollY), name).toBe(scrolled);
  }
});

test("keeps the console when the code of the palette or of the shortcuts does not come, and loads it when asked again", async ({
  page,
  paths,
  openConsole,
}) => {
  // Their code fails to come, while the browser is idle and when they are asked for.
  const chunks = /\/assets\/(?:command-palette|shortcuts-dialog)-[\w-]+\.js$/;
  await page.route(chunks, (route) => route.abort());
  await openConsole(paths.environment());
  const heading = (await page.locator("main h1").textContent())!;
  for (const [key, notice] of [
    ["Control+k", "La palette n'a pas pu se charger."],
    ["?", "Les raccourcis n'ont pas pu se charger."],
  ] as const) {
    await page.keyboard.press(key);
    await expect(page.getByRole("status").filter({ hasText: notice }), key).toBeVisible();
    await expect(page.locator("main h1"), key).toHaveText(heading);
    await expect(page.getByRole("navigation", { name: "Navigation" }), key).toBeVisible();
    await expect(page.getByRole("dialog"), key).toHaveCount(0);
  }

  // The network back, the next asking loads the code.
  await page.unroute(chunks);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog").getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Raccourcis clavier" })).toBeVisible();
});

test.describe("in forced colours", () => {
  test.use({ forcedColors: "active" });

  test("shows the focus of a button, a row, a step of the timeline, an item of a menu and of the palette", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.runs());
    const unseen: string[] = [];
    const check = async (what: string) => {
      await still(page);
      if (!(await focusShows(page)).shows) {
        unseen.push(`${what}: ${await focused(page)}`);
      }
    };
    // A button.
    await page.getByRole("button", { name: "Relire maintenant" }).focus();
    await check("a button");
    // A row of the runs.
    await page.locator("main h1").focus();
    await tabTo(page, { selector: "[data-run]" });
    await check("a row");
    /**
     * A highlighted item of a list (a menu, the palette), against the same item once ArrowDown has
     * moved the highlight on: its focus, or its field's, stays where it was.
     */
    const highlightShows = async (what: string, item: Locator) => {
      await expect(item).toHaveAttribute("data-highlighted");
      await still(page);
      const at = (await item.boundingBox())!;
      const clip = { x: at.x - 2, y: at.y - 2, width: at.width + 4, height: at.height + 4 };
      const lit = await page.screenshot({ clip, animations: "disabled", caret: "hide" });
      await page.keyboard.press("ArrowDown");
      await expect(item).not.toHaveAttribute("data-highlighted");
      await still(page);
      if (lit.equals(await page.screenshot({ clip, animations: "disabled", caret: "hide" }))) {
        unseen.push(what);
      }
    };
    // An item of a menu, highlighted from the keyboard.
    await page.getByRole("button", { name: /^Statut/ }).focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await highlightShows("an item of a menu", menu.getByRole("menuitemradio").first());
    await page.keyboard.press("Escape");

    // An option of the palette.
    await page.keyboard.press("Control+k");
    await highlightShows("an option of the palette", page.getByRole("option").first());
    await page.keyboard.press("Escape");

    // A step of the timeline.
    await openConsole(paths.run(RUN.failed));
    await page.locator("main h1").focus();
    await tabTo(page, { selector: '[role="row"]' });
    await check("a step of the timeline");

    expect(unseen).toEqual([]);
  });

  test("writes what the empty field of the palette waits for once, in the colour of a placeholder", async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.environment());
    await page.keyboard.press("Control+k");
    const field = page.getByRole("dialog").getByRole("combobox");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    const drawn = await field.evaluate((input) => {
      // GrayText, as forced colours draw it.
      const probe = document.createElement("span");
      probe.style.color = "GrayText";
      document.body.append(probe);
      const grayText = getComputedStyle(probe).color;
      probe.remove();
      // The text drawn over the field, where colours are not forced, for an ellipsis.
      const over = input.parentElement!.querySelector(":scope > [aria-hidden]")!;
      return {
        over: getComputedStyle(over).display,
        placeholder: getComputedStyle(input, "::placeholder").color,
        grayText,
      };
    });
    expect(drawn.over, "the text drawn over the field").toBe("none");
    expect(drawn.placeholder, "the placeholder of the field").toBe(drawn.grayText);
  });
});
