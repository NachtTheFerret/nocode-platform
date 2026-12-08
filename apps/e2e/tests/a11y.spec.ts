import { type Page } from "@playwright/test";

import { FIRST_ORDER } from "#fixtures/data";
import { expectAccessible } from "#tests/accessibility";
import { expect, type Paths, still, test } from "#tests/fixtures";
import { type PageName, PAGES } from "#tests/pages";
import { where } from "#tests/projects";

// The automatic accessibility checks of axe-core (WCAG 2.0 to 2.2, A and AA) over the pages the
// layout checks visit and the popups the viewer opens on them, in both themes, at the width of
// each project: no violation at all, but the false positives accessibility.ts lists, each one
// with its reason.

/**
 * A tap on a touch screen, a click with a mouse. Not `pressWhereItIs` of fixtures.ts: Playwright
 * scrolls the control into view first, as these checks are about what opens, not about where its
 * control is drawn; a control further down a page (the deletion of an environment, at the end of
 * its settings) may be below the fold of a phone.
 */
async function press(page: Page, name: string | RegExp) {
  const control = page.getByRole("button", { name }).first();
  if (test.info().project.use.hasTouch) {
    await control.tap();
  } else {
    await control.click();
  }
}

/** The pages axe reads, of those the layout checks visit. */
const CHECKED: PageName[] = [
  "home",
  "new project",
  "project",
  "project with long names",
  "project settings",
  "project editor settings",
  "project repository settings",
  "new environment",
  "environment settings",
  "overview",
  "overview of a refused key",
  "overview of an unreachable environment",
  "workflows",
  "database",
  "database engine",
  "database rows",
  "database mcd",
  "flux",
  "flux with a workflow chosen",
  "flux filtered",
  "events",
  "workflow",
  "api with its routes",
  "runs of revision 3, filtered",
  "documentation of a workflow",
  "workflow in the request",
  "application",
  "application of a refused key",
  "runs",
  "runs with one chosen",
  "failed run",
  "settings",
  "page not found",
];

interface Opened {
  name: string;
  path: (paths: Paths) => string;
  /** The widths it shows at. */
  applies?: (width: number) => boolean;
  /** Opens it, and waits until it is there. */
  open: (page: Page) => Promise<void>;
}

/** The details of a describe for the widths where `applies` holds, every one without it. */
const whereItApplies = (applies?: (width: number) => boolean) =>
  where(({ width }) => applies?.(width) ?? true);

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
    name: "the panel of a row",
    path: (paths) => paths.fluxDatabase("?table=orders"),
    open: async (page) => {
      await press(page, `Ouvrir la ligne ${FIRST_ORDER}`);
      await expect(page.getByRole("region", { name: `Ligne ${FIRST_ORDER}` })).toBeVisible();
    },
  },
  {
    name: "a row in JSON",
    path: (paths) => paths.fluxDatabase("?table=orders"),
    open: async (page) => {
      await press(page, `Voir la ligne ${FIRST_ORDER} en JSON`);
      await press(page, "Modifier le JSON");
      await expect(page.getByRole("textbox", { name: "La ligne en JSON" })).toBeVisible();
    },
  },
  {
    name: "a new row",
    path: (paths) => paths.fluxDatabase("?table=orders"),
    open: async (page) => {
      await press(page, "Ajouter une ligne");
      await expect(page.getByRole("region", { name: "Nouvelle ligne de orders" })).toBeVisible();
    },
  },
  {
    name: "the menu of a column",
    path: (paths) => paths.fluxDatabase("?table=orders"),
    open: async (page) => {
      await press(page, "Actions sur la colonne quantity");
      await expect(page.getByRole("menu")).toBeVisible();
    },
  },
  {
    name: "the deletion of rows",
    path: (paths) => paths.fluxDatabase("?table=orders"),
    open: async (page) => {
      await page.getByRole("checkbox", { name: "Choisir les lignes de la page" }).check();
      await press(page, "Supprimer 50 lignes");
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
    for (const name of CHECKED) {
      test(`${name} passes the checks of axe`, async ({ page, paths, openConsole }) => {
        await openConsole(PAGES[name](paths), { preferences: { theme } });
        await expectAccessible(page, `${name}, ${theme}`);
      });
    }

    for (const { name, path, applies, open } of OPENED) {
      test.describe("", whereItApplies(applies), () => {
        test(`${name}, open, passes the checks of axe`, async ({ page, paths, openConsole }) => {
          await openConsole(path(paths), { preferences: { theme } });
          await open(page);
          // Its entrance over: axe reads the colours as they end.
          await still(page);
          await expectAccessible(page, `${name}, ${theme}`);
        });
      });
    }
  });
}
