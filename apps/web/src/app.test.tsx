// The styles of the app: some tests check what a viewer sees of the focus, and the contrast.
import "./styles.css";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import {
  getCheckEnvironmentMockHandler,
  getCreateProjectMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
} from "#src/api/generated/api.msw";
import type { Project } from "#src/api/generated/api.schemas";
import { JsonPreview } from "#src/components/json-preview";
import { RunTimeline } from "#src/components/run-timeline";
import { RunStatusLabel, RunStatusPill } from "#src/components/status";
import { Button } from "#src/components/ui/button";
import { Input } from "#src/components/ui/input";
import {
  applyPreferences,
  DEFAULT_PREFERENCES,
  getPreferences,
  PREFERENCES_KEY,
  setPreferences,
} from "#src/lib/preferences";
import { LOCAL, PRODUCTION, PROJECT, project, run, runs, up, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

// The whole SPA, routes included, against MSW.

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(({ params }) =>
    params.environmentId === LOCAL
      ? up
      : { state: "unreachable", message: "api.boutique.example did not answer within 5 s" },
  ),
);

afterEach(() => {
  focusManager.setFocused(undefined);
});

const ctrlK = (target: EventTarget = document.body) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));

const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;

/** The colour that layers of CSS colours make, painted one over the other: sRGB, 0 to 255. */
function paint(...layers: string[]) {
  pixel.clearRect(0, 0, 1, 1);
  for (const layer of layers) {
    pixel.fillStyle = layer;
    pixel.fillRect(0, 0, 1, 1);
  }
  return [...pixel.getImageData(0, 0, 1, 1).data];
}

/** The backgrounds under an element, from the first opaque one up to its own. */
function backgrounds(element: Element | null) {
  const layers: string[] = [];
  for (let node = element; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    const alpha = paint(color)[3]!;
    if (alpha > 0) {
      layers.unshift(color);
    }
    if (alpha === 255) {
      break;
    }
  }
  return layers;
}

/** WCAG 2 contrast of two sRGB colours. */
function contrast(a: number[], b: number[]) {
  const luminance = ([r, g, b]: number[]) =>
    [r!, g!, b!]
      .map((channel) => channel / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index]!, 0);
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/** Each text of `root` below 4.5:1 against what is under it, and each field border below 3:1. */
function unreadable(root: Element) {
  const found: string[] = [];
  for (const element of root.querySelectorAll("*")) {
    const text = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join("")
      .trim();
    if (!text || element.closest(".sr-only")) {
      continue;
    }
    const under = backgrounds(element);
    const ratio = contrast(paint(...under, getComputedStyle(element).color), paint(...under));
    if (ratio < 4.5) {
      found.push(`« ${text} » ${ratio.toFixed(2)}:1`);
    }
  }
  for (const field of root.querySelectorAll("input:not([type=checkbox])")) {
    const around = backgrounds(field.parentElement);
    const fill = [...around, getComputedStyle(field).backgroundColor];
    const border = paint(...fill, getComputedStyle(field).borderTopColor);
    const ratio = Math.min(contrast(border, paint(...around)), contrast(border, paint(...fill)));
    if (ratio < 3) {
      found.push(
        `the border of ${field.getAttribute("aria-label") ?? "a field"} ${ratio.toFixed(2)}:1`,
      );
    }
  }
  return found;
}

/** Once the colours of a theme are no longer on their way. */
const settled = () =>
  expect
    .poll(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition))
    .toEqual([]);

const STATUSES = [
  "pending",
  "running",
  "sleeping",
  "waiting",
  "paused",
  "completed",
  "failed",
  "cancelled",
];

/** What the pages of a run put on their surfaces, and the chosen row of the runs. */
function Swatches() {
  return (
    <div>
      {["bg-background", "bg-card"].map((surface) => (
        <div key={surface} className={`${surface} p-2`}>
          {STATUSES.map((status) => (
            <RunStatusPill key={status} status={status} />
          ))}
          <span className="text-muted-foreground">v1</span>
          <JsonPreview value={{ order: [1, "o-1", true, null] }} />
          <Input aria-label={`a field on ${surface}`} />
          <Button variant="destructive">Retirer Production</Button>
        </div>
      ))}
      <div className="bg-accent p-2">
        {STATUSES.map((status) => (
          <RunStatusLabel key={status} status={status} />
        ))}
        <span className="text-muted-foreground">0198f0b2</span>
      </div>
    </div>
  );
}

describe("an address that names no page", () => {
  it("says so, with the way home", async () => {
    const screen = await renderApp("/an/old/link");
    await expect.element(screen.getByRole("heading", { name: "Page introuvable" })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Revenir à l'accueil" })).toBeVisible();
  });
});

describe("the shell", () => {
  it("is dark unless the viewer chose otherwise", async () => {
    await renderApp("/");

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    setPreferences({ theme: "light" });
    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
  });

  it("takes the theme chosen in another tab", async () => {
    await renderApp("/");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ theme: "light" }));
    window.dispatchEvent(
      new StorageEvent("storage", { key: PREFERENCES_KEY, storageArea: localStorage }),
    );

    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("reads in both themes: its text at 4.5:1 at least, the borders of its fields at 3:1", async () => {
    for (const theme of ["dark", "light"] as const) {
      applyPreferences({ ...DEFAULT_PREFERENCES, theme });
      const screen = await render(<Swatches />);
      expect(unreadable(screen.container), theme).toEqual([]);
      await screen.unmount();
    }

    const screen = await renderApp("/");
    await expect.element(screen.getByTitle("3 échecs en 24 h")).toBeVisible();
    await expect.element(screen.getByText("3 échoués en 24 h")).toBeVisible();
    for (const theme of ["dark", "light"] as const) {
      setPreferences({ theme });
      await expect
        .poll(() => document.documentElement.classList.contains("dark"))
        .toBe(theme === "dark");
      await settled();
      expect(unreadable(document.body), theme).toEqual([]);
    }
  });

  it("shows by more than a shade where the keyboard is: the item of the palette, a step of a run", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    const lit = (element: Element) => getComputedStyle(element).boxShadow;

    ctrlK();
    const options = screen.getByRole("option");
    await expect.element(options.first()).toHaveAttribute("data-highlighted");
    expect(lit(options.first().element())).not.toBe(lit(options.nth(1).element()));
    await userEvent.keyboard("{Escape}");
    await screen.unmount();

    await render(
      <RunTimeline
        run={run}
        now={Date.parse("2026-11-10T12:00:00.000Z")}
        selected="label"
        onSelect={() => {}}
      />,
    );
    const row = (key: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find((candidate) =>
        candidate.textContent?.startsWith(key),
      )!;
    // The chosen step, and another.
    for (const key of ["label", "reserve"]) {
      const idle = lit(row(key));
      row(key).focus();
      expect(row(key).matches(":focus-visible")).toBe(true);
      expect(lit(row(key)), key).not.toBe(idle);
      row(key).blur();
    }
  });

  it("says when an environment can no longer be checked, without its failures of before", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/state", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(up),
      ),
    );
    const screen = await renderApp("/");
    const sidebar = screen.getByRole("navigation", { name: "Navigation" });
    await expect.element(sidebar.getByTitle("3 échecs en 24 h").first()).toBeVisible();

    down = true;
    // Back to the tab: each environment is checked again.
    focusManager.setFocused(true);

    await expect
      .element(sidebar.getByRole("link", { name: /^Local ?, L'outil n'a pas pu vérifier/ }))
      .toBeVisible();
    expect(sidebar.getByTitle(/échecs? en 24 h/).elements()).toEqual([]);
  });

  it("lists the projects and their environments in the sidebar, with their failures", async () => {
    const screen = await renderApp("/");
    const sidebar = screen.getByRole("navigation", { name: "Navigation" });

    await expect.element(sidebar.getByRole("link", { name: "Boutique" })).toBeVisible();
    await expect.element(sidebar.getByRole("link", { name: /^Local ?, Joignable/ })).toBeVisible();
    await expect
      .element(sidebar.getByRole("link", { name: /^Production ?, Injoignable/ }))
      .toBeVisible();
    await expect.element(sidebar.getByTitle("3 échecs en 24 h")).toBeVisible();
  });

  it("folds the sidebar to an icon rail, and keeps it so", async () => {
    const screen = await renderApp("/");

    await screen.getByRole("button", { name: "Replier la barre latérale" }).click();

    await expect
      .element(screen.getByRole("button", { name: "Déplier la barre latérale" }))
      .toBeVisible();
    expect(getPreferences().sidebar).toBe("closed");
  });

  it("opens the palette with Ctrl K, and goes where it is told", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    await screen.getByRole("combobox").fill("Réglages");
    await expect.element(screen.getByRole("option", { name: /Réglages/ })).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");

    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();
  });

  it("goes from the palette to a project, then to the runs of one of its environments", async () => {
    worker.use(
      getListEnvironmentRunsMockHandler(runs),
      getListEnvironmentWorkflowsMockHandler(workflows),
    );
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    ctrlK();
    await screen.getByRole("combobox").fill("Boutique");
    // Enter takes the highlighted option: wait until it is the one asked for.
    await expect
      .element(screen.getByRole("option", { name: /Projet$/ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => screen.router.state.location.pathname).toBe(`/projects/${PROJECT}`);

    ctrlK();
    await screen.getByRole("combobox").fill("Local › Runs");
    await expect
      .element(screen.getByRole("option", { name: /Local › Runs/ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe(`/projects/${PROJECT}/environments/${LOCAL}/runs`);
  });

  it("says to open an environment first when a run id is pasted elsewhere", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    ctrlK();
    await screen.getByRole("combobox").fill(run.id);
    await expect
      .element(screen.getByRole("option", { name: /Ouvrez d'abord un environnement/ }))
      .toBeVisible();
    await userEvent.keyboard("{Enter}");

    expect(screen.router.state.location.pathname).toBe("/");
  });

  it("opens the palette empty again, however it was closed: Ctrl K too", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    ctrlK();
    await screen.getByRole("combobox").fill("boutique");
    ctrlK(screen.getByRole("combobox").element());
    await expect.poll(() => screen.getByRole("combobox").elements().length).toBe(0);

    ctrlK();
    await expect.element(screen.getByRole("combobox")).toHaveValue("");
  });

  it("says in the palette that the projects are loading, or could not load, not that nothing matches", async () => {
    // The API answers once the palette says it waits for it, and fails.
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    // A request left waiting would hold the worker as it stops.
    onTestFinished(() => answer());
    let asked = 0;
    worker.use(
      http.get("*/projects", async () => {
        asked += 1;
        await answered;
        return HttpResponse.json({ statusCode: 503, message: "down" }, { status: 503 });
      }),
    );
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    ctrlK();
    await screen.getByRole("combobox").fill("Boutique");
    const palette = screen.getByRole("dialog");
    await expect.element(palette.getByText("Chargement des projets…")).toBeVisible();
    expect(palette.getByText("Rien ne correspond.").elements()).toEqual([]);

    answer();
    await expect.element(palette.getByText("Les projets n'ont pas pu se charger.")).toBeVisible();
    expect(palette.getByText("Rien ne correspond.").elements()).toEqual([]);
    const before = asked;
    await palette.getByRole("button", { name: "Réessayer" }).click();
    await expect.poll(() => asked).toBe(before + 1);
  });

  it("lists every shortcut on ?, and leaves the one-key ones off when the viewer says so", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    setPreferences({ shortcuts: false });
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    // A key with Ctrl always works: once its palette shows, the render after « ? » has happened.
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    await expect.element(screen.getByRole("combobox")).toBeVisible();
    expect(screen.getByText("Raccourcis clavier").elements()).toEqual([]);
    await userEvent.keyboard("{Escape}");

    setPreferences({ shortcuts: true });
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    await expect.element(screen.getByRole("heading", { name: "Raccourcis clavier" })).toBeVisible();
    await expect.element(screen.getByText("Run suivant de la liste")).toBeVisible();
  });
});

describe("the home page", () => {
  it("lists the projects, and how each environment is doing", async () => {
    const screen = await renderApp("/");
    const main = screen.getByRole("main");

    await expect.element(main.getByRole("link", { name: "Boutique" })).toBeVisible();
    await expect.element(main.getByText("3 échoués en 24 h")).toBeVisible();
    await expect.element(main.getByText("2 en cours")).toBeVisible();
    await expect.element(main.getByText("1 en attente d'un événement")).toBeVisible();
    await expect.element(main.getByText("Injoignable : pas de réponse")).toBeVisible();
  });

  it("says when an environment has nothing running and nothing failed", async () => {
    worker.use(
      getCheckEnvironmentMockHandler({
        ...up,
        runs: {},
        recent: { hours: 24, runs: 4, failed: 0 },
      }),
    );
    const screen = await renderApp("/");

    await expect.element(screen.getByText("Rien en cours, rien en échec").first()).toBeVisible();
  });

  it("counts the failures since the start for a project of revision 0", async () => {
    worker.use(
      getCheckEnvironmentMockHandler({
        ...up,
        runs: { failed: 7, completed: 90 },
        counts: "all",
        recent: null,
        revision: 0,
      }),
    );
    const screen = await renderApp("/");

    await expect.element(screen.getByRole("main").getByText("7 échoués").first()).toBeVisible();
  });

  it("says when an environment can no longer be checked, not how it was", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/state", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json({ ...up, runs: {}, recent: { hours: 24, runs: 0, failed: 0 } }),
      ),
    );
    const screen = await renderApp("/");
    await expect.element(screen.getByText("Rien en cours, rien en échec").first()).toBeVisible();

    down = true;
    // Back to the tab: each environment is checked again.
    focusManager.setFocused(true);

    const failed = screen
      .getByRole("main")
      .getByText("L'outil n'a pas pu vérifier cet environnement");
    await expect.poll(() => failed.elements().length).toBe(2);
    expect(screen.getByText("Rien en cours, rien en échec").elements()).toEqual([]);
  });

  it("invites to create the first project", async () => {
    worker.use(getListProjectsMockHandler({ projects: [] }));
    const screen = await renderApp("/");

    await expect
      .element(screen.getByText("Aucun projet pour l'instant : créez le premier."))
      .toBeVisible();
  });

  it("creates a project and opens its page", async () => {
    const created: Project = { ...project, id: PRODUCTION, name: "Support", environments: [] };
    let projects = [project];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getCreateProjectMockHandler(async ({ request }) => {
        expect(await request.json()).toEqual({ name: "Support" });
        projects = [...projects, created];
        return created;
      }),
    );
    const screen = await renderApp("/");

    await screen.getByRole("textbox", { name: "Nom" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(screen.getByRole("heading", { name: "Support", level: 1 })).toBeVisible();
    await expect.element(screen.getByText(/pas encore d'environnement/)).toBeVisible();
  });

  it("refuses a project without a name, before asking the API", async () => {
    const screen = await renderApp("/");

    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(screen.getByText("Donnez un nom au projet")).toBeVisible();
  });

  it("says the projects could not load, then loads them on a retry", async () => {
    worker.use(
      http.get("*/projects", () => new HttpResponse(null, { status: 503 }), { once: true }),
    );
    const screen = await renderApp("/");

    await expect
      .element(screen.getByRole("main").getByRole("alert"))
      .toMatchTextContent(/n'ont pas pu se charger/);
    await screen.getByRole("button", { name: "Réessayer" }).click();
    await expect
      .element(screen.getByRole("main").getByRole("link", { name: "Boutique" }))
      .toBeVisible();
  });
});
