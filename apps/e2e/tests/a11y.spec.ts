import { type Page } from "@playwright/test";

import { RUN } from "#fixtures/data";
import { expectAccessible } from "#tests/accessibility";
import { expect, type Paths, still, test } from "#tests/fixtures";

// The automatic accessibility checks of axe-core (WCAG 2.0 to 2.2, A and AA) over the pages the
// layout checks visit and the popups the viewer opens on them, in both themes, at the width of
// each project: no violation at all, but the false positives accessibility.ts lists, each one
// with its reason.

const widthOf = (page: Page) => page.viewportSize()!.width;

/** A tap on a touch screen, a click with a mouse. */
async function press(page: Page, name: string | RegExp) {
  const control = page.getByRole("button", { name }).first();
  if (test.info().project.use.hasTouch) {
    await control.tap();
  } else {
    await control.click();
  }
}

const PAGES: { name: string; path: (paths: Paths) => string }[] = [
  { name: "home", path: (paths) => paths.home },
  { name: "new project", path: (paths) => paths.newProject },
  { name: "project", path: (paths) => paths.shop },
  { name: "project with long names", path: (paths) => paths.long },
  { name: "project settings", path: (paths) => paths.projectSettings },
  { name: "new environment", path: (paths) => paths.newEnvironment },
  { name: "environment settings", path: (paths) => paths.environmentSettings() },
  { name: "overview", path: (paths) => paths.environment("local") },
  { name: "overview of a refused key", path: (paths) => paths.environment("production") },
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
  { name: "failed run", path: (paths) => paths.run(RUN.failed) },
  { name: "settings", path: (paths) => paths.settings },
  { name: "page not found", path: () => "/nowhere" },
];

interface Opened {
  name: string;
  path: (paths: Paths) => string;
  /** The widths it shows at. */
  applies?: (width: number) => boolean;
  /** Opens it, and waits until it is there. */
  open: (page: Page) => Promise<void>;
}

const OPENED: Opened[] = [
  {
    name: "the palette",
    path: (paths) => paths.runs(),
    open: async (page) => {
      await page.keyboard.press("Control+k");
      await expect(page.getByRole("combobox")).toBeFocused();
    },
  },
  {
    name: "the sheet of shortcuts",
    path: (paths) => paths.runs(),
    open: async (page) => {
      await page.keyboard.press("?");
      await expect(page.getByRole("dialog", { name: "Raccourcis clavier" })).toBeVisible();
    },
  },
  {
    name: "the menu of a filter",
    path: (paths) => paths.runs(),
    open: async (page) => {
      await press(page, /^Statut/);
      await expect(page.getByRole("menu")).toBeVisible();
    },
  },
  {
    name: "the panel of the columns",
    path: (paths) => paths.runs(),
    applies: (width) => width >= 768,
    open: async (page) => {
      await press(page, /^Colonnes/);
      await expect(page.getByRole("dialog")).toBeVisible();
    },
  },
  {
    name: "the menu of a row",
    path: (paths) => paths.runs(),
    open: async (page) => {
      await press(page, /^Actions sur le run/);
      await expect(page.getByRole("menu")).toBeVisible();
    },
  },
  {
    name: "the navigation drawer",
    path: (paths) => paths.environment("local"),
    applies: (width) => width < 1024,
    open: async (page) => {
      await press(page, "Ouvrir la navigation");
      await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
    },
  },
  {
    name: "the first step of a deletion",
    path: (paths) => paths.environmentSettings(),
    open: async (page) => {
      await press(page, "Supprimer l'environnement…");
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
  {
    name: "the second step of a deletion",
    path: (paths) => paths.environmentSettings(),
    open: async (page) => {
      await press(page, "Supprimer l'environnement…");
      await press(page, "Je veux supprimer Local");
      await expect(page.getByRole("textbox", { name: "Nom de l'environnement" })).toBeFocused();
    },
  },
  {
    name: "the deletion of a project",
    path: (paths) => paths.projectSettings,
    open: async (page) => {
      await press(page, "Supprimer le projet…");
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
  {
    name: "the question before saving what does not answer",
    // Its key is refused: its test fails.
    path: (paths) => paths.environmentSettings("production"),
    open: async (page) => {
      await press(page, /^Enregistrer$/);
      await expect(
        page.getByRole("alertdialog", { name: "Enregistrer quand même ?" }),
      ).toBeVisible();
    },
  },
];

for (const theme of ["dark", "light"] as const) {
  test.describe(`in the ${theme} theme`, () => {
    for (const { name, path } of PAGES) {
      test(`${name} passes the checks of axe`, async ({ page, paths, openConsole }) => {
        await openConsole(path(paths), { preferences: { theme } });
        await expectAccessible(page, `${name}, ${theme}`);
      });
    }

    for (const { name, path, applies, open } of OPENED) {
      test(`${name}, open, passes the checks of axe`, async ({ page, paths, openConsole }) => {
        test.skip(applies !== undefined && !applies(widthOf(page)), "not at this width");
        await openConsole(path(paths), { preferences: { theme } });
        await open(page);
        // Its entrance over: axe reads the colours as they end.
        await still(page);
        await expectAccessible(page, `${name}, ${theme}`);
      });
    }
  });
}
