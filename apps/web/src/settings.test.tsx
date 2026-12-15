// The settings page: each choice applies at once and stays; the example date follows the format and
// the zone; the resets, all of them or the columns only; the size of a page of runs reaches the
// request; the density reaches the rows.
import "./styles.css";
import { http, HttpResponse } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { page as browser } from "vitest/browser";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
} from "#src/api/generated/api.msw";
import { getPreferences, PREFERENCES_KEY, setTablePreferences } from "#src/lib/preferences";
import { absolute } from "#src/lib/time";
import { manyRuns, project, runs, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
);

type Screen = Awaited<ReturnType<typeof renderApp>>;

/** Presses `option` in the group of buttons `group`, and expects it said as the chosen one. */
async function choose(screen: Screen, group: string, option: string) {
  const button = screen
    .getByRole("group", { name: group })
    .getByRole("button", { name: option, exact: true });
  await button.click();
  await expect.element(button).toHaveAttribute("aria-pressed", "true");
}

const pressed = (screen: Screen, group: string) =>
  screen
    .getByRole("group", { name: group })
    .getByRole("button")
    .elements()
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent);

describe("the settings", () => {
  it("tie the hint of a setting to its control, for a screen reader", async () => {
    const screen = await renderApp("/settings");

    await expect
      .element(screen.getByRole("group", { name: "Rythme du direct" }))
      .toHaveAccessibleDescription(
        "Tant que l'onglet est visible, la première page de runs est relue à ce rythme.",
      );
    await expect
      .element(screen.getByRole("group", { name: "Raccourcis à une touche" }))
      .toHaveAccessibleDescription(/À désactiver si une aide technique utilise ces touches\.$/);
    await expect
      .element(screen.getByRole("button", { name: "Réinitialiser les colonnes" }))
      .toHaveAccessibleDescription(
        "L'ordre, la largeur, l'épinglage et les colonnes masquées des tableaux.",
      );
    // A setting without a hint has no description.
    await expect
      .element(screen.getByRole("group", { name: "Thème" }))
      .not.toHaveAccessibleDescription();
  });

  it("apply each choice at once, say which one is chosen, and keep it", async () => {
    let screen = await renderApp("/settings");
    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();
    const html = document.documentElement;

    await choose(screen, "Thème", "Clair");
    expect(html.classList.contains("dark")).toBe(false);
    await choose(screen, "Densité des tableaux", "Confortable");
    expect(html.dataset.density).toBe("comfort");
    await choose(screen, "Taille du texte", "Grande");
    expect(html.dataset.textSize).toBe("large");
    expect(getComputedStyle(html).fontSize).toBe("16px");
    await choose(screen, "Format des dates", "Absolues");
    await choose(screen, "Fuseau des dates", "UTC");
    await choose(screen, "Rythme du direct", "10 s");
    await choose(screen, "Runs par page", "25");
    await choose(screen, "Raccourcis à une touche", "Désactivés");

    const chosen = {
      theme: "light",
      density: "comfort",
      textSize: "large",
      dates: "absolute",
      timeZone: "utc",
      live: 10,
      pageSize: 25,
      shortcuts: false,
    };
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY)!)).toMatchObject(chosen);

    // Opened again, over what the browser kept: the same choices, said as chosen.
    await screen.unmount();
    screen = await renderApp("/settings", { keepPreferences: true });
    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();
    expect(getPreferences()).toMatchObject(chosen);
    for (const [group, option] of [
      ["Thème", "Clair"],
      ["Densité des tableaux", "Confortable"],
      ["Taille du texte", "Grande"],
      ["Format des dates", "Absolues"],
      ["Fuseau des dates", "UTC"],
      ["Rythme du direct", "10 s"],
      ["Runs par page", "25"],
      ["Raccourcis à une touche", "Désactivés"],
    ] as const) {
      expect(pressed(screen, group), group).toEqual([option]);
    }
    expect(html.classList.contains("dark")).toBe(false);
  });

  it("greys the secondary files of the explorer at first, and shows or hides them as chosen", async () => {
    let screen = await renderApp("/settings");
    await expect.element(screen.getByRole("heading", { name: "Éditeur", level: 2 })).toBeVisible();
    expect(pressed(screen, "Fichiers secondaires")).toEqual(["Grisés"]);
    await expect
      .element(screen.getByRole("group", { name: "Fichiers secondaires" }))
      .toHaveAccessibleDescription(/^Dans l'explorateur : la configuration à la racine/);

    await choose(screen, "Fichiers secondaires", "Masqués");
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY)!)).toMatchObject({
      secondaryFiles: "hidden",
    });
    await screen.unmount();
    screen = await renderApp("/settings", { keepPreferences: true });
    await expect.element(screen.getByRole("heading", { name: "Éditeur", level: 2 })).toBeVisible();
    expect(pressed(screen, "Fichiers secondaires")).toEqual(["Masqués"]);
    await choose(screen, "Fichiers secondaires", "Normaux");
    expect(getPreferences().secondaryFiles).toBe("normal");
  });

  it("shows the example date in the format and the zone chosen", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-11-10T12:00:00.000Z"));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const screen = await renderApp("/settings");
    const example = () => screen.getByText(/^Exemple : /).element().textContent;
    // Three minutes ago, by the clock of the page.
    const sample = new Date(Date.now() - 3 * 60_000).toISOString();
    await expect.poll(example).toBe("Exemple : il y a 3 minutes");

    await choose(screen, "Format des dates", "Absolues");
    expect(example()).toBe(`Exemple : ${absolute(sample, "local")}`);
    await choose(screen, "Fuseau des dates", "UTC");
    expect(example()).toBe(`Exemple : ${absolute(sample, "utc")}`);
    // UTC is the hour of the instant itself: 11:57.
    expect(example()).toContain("11:57");
  });

  it("shows the page in the language chosen, its dates too, and keeps it", async () => {
    let screen = await renderApp("/settings");
    await screen.getByRole("combobox", { name: "Langue" }).selectOptions("English");

    await expect.element(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
    await expect.element(screen.getByText("Example: 3 minutes ago")).toBeVisible();
    await expect.poll(() => document.title).toBe("Settings");
    expect(document.documentElement.lang).toBe("en");
    // Nothing left in French but the name of the language itself.
    const text = screen.getByRole("main").element().textContent.replace("Français", "");
    expect(text).not.toMatch(/[éèêàùç«»]/);
    // The month in letters: 10/11 is not the same day for every reader of English.
    await choose(screen, "Date format", "Absolute");
    await expect
      .element(screen.getByText(/^Example: [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2}:\d{2}$/))
      .toBeVisible();

    await screen.unmount();
    screen = await renderApp("/settings", { keepPreferences: true });
    await screen.getByRole("combobox", { name: "Language" }).selectOptions("Français");
    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();
    expect(document.documentElement.lang).toBe("fr");
  });

  it("puts back every setting, or the columns only", async () => {
    const screen = await renderApp("/settings");
    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();
    await choose(screen, "Thème", "Clair");
    setTablePreferences("runs", { hidden: ["workflow"], pinned: ["status"] });

    await screen.getByRole("button", { name: "Réinitialiser les colonnes" }).click();
    expect(getPreferences().tables).toEqual({});
    expect(getPreferences().theme).toBe("light");

    setTablePreferences("runs", { hidden: ["workflow"] });
    await screen.getByRole("button", { name: "Tout réinitialiser" }).click();
    expect(getPreferences().theme).toBe("dark");
    expect(getPreferences().tables).toEqual({});
    await expect
      .element(screen.getByRole("group", { name: "Thème" }).getByRole("button", { name: "Sombre" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("puts « Tout réinitialiser » at the end of the line of the title, at the start of its own when it goes under", async () => {
    onTestFinished(() => browser.viewport(1280, 800));
    for (const width of [1280, 360]) {
      await browser.viewport(width, 800);
      const screen = await renderApp("/settings");
      const heading = screen.getByRole("heading", { name: "Réglages", level: 1 });
      await expect.element(heading).toBeVisible();
      const title = heading.element().getBoundingClientRect();
      const reset = screen
        .getByRole("button", { name: "Tout réinitialiser" })
        .element()
        .getBoundingClientRect();
      const line = heading.element().parentElement!.getBoundingClientRect();
      if (width === 1280) {
        expect(reset.top, "on the line of the title").toBeLessThan(title.bottom);
        expect(reset.right, "at its end").toBeCloseTo(line.right, 0);
      } else {
        expect(reset.top, "under the title").toBeGreaterThanOrEqual(title.bottom);
        expect(reset.left, "at the start of its line").toBeCloseTo(title.left, 0);
      }
      await screen.unmount();
    }
  });

  it("asks the project for as many runs per page as chosen", async () => {
    const asked: string[] = [];
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("limit") ?? "");
        return HttpResponse.json(manyRuns(25));
      }),
    );
    const screen = await renderApp("/settings");
    await choose(screen, "Runs par page", "25");

    await screen.unmount();
    const runsPage = await renderApp(`/projects/boutique/environments/local/runs`, {
      keepPreferences: true,
    });
    await expect.element(runsPage.getByRole("table", { name: "Runs" })).toBeVisible();
    expect(asked).toContain("25");
    expect(asked).not.toContain("50");
  });

  it("makes the rows of the runs taller in the comfortable density", async () => {
    const heightOfRows = async (density: "Compacte" | "Confortable") => {
      const settings = await renderApp("/settings", { keepPreferences: true });
      await choose(settings, "Densité des tableaux", density);
      await settings.unmount();
      const screen = await renderApp(`/projects/boutique/environments/local/runs`, {
        keepPreferences: true,
      });
      const row = screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(1);
      await expect.element(row).toBeVisible();
      const height = row.element().getBoundingClientRect().height;
      await screen.unmount();
      return height;
    };
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);

    const compact = await heightOfRows("Compacte");
    const comfort = await heightOfRows("Confortable");
    expect(compact).toBeCloseTo(2.125 * rem, 0);
    expect(comfort).toBeCloseTo(2.75 * rem, 0);
  });
});

describe("the author of the commits", () => {
  it("keeps the name and the e-mail given, in this browser", async () => {
    const screen = await renderApp("/settings");
    await screen.getByRole("textbox", { name: "Votre nom" }).fill("Ada Lovelace");
    await screen.getByRole("textbox", { name: "Votre e-mail" }).fill("ada@example.com");

    expect(getPreferences().author).toEqual({ name: "Ada Lovelace", email: "ada@example.com" });
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY)!).author).toEqual({
      name: "Ada Lovelace",
      email: "ada@example.com",
    });
  });
});
