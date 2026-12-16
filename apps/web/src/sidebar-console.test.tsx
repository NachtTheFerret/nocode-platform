import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Project } from "#src/api/generated/api.schemas";
import { getPreferences, setPreferences } from "#src/lib/preferences";
import { engine, project, RUN, run, runs, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const DEV = "0198f0b2-0000-7000-8000-0000000000e1";

/** Boutique with Dev, the environment the tool deploys, between Local and Production. */
const boutique: Project = {
  ...project,
  environments: [
    project.environments[0]!,
    {
      ...project.environments[0]!,
      id: DEV,
      slug: "dev",
      name: "Dev",
      deployedByTool: true,
      deployments: [],
    },
    project.environments[1]!,
  ],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  // What the pages of an environment read: its workflows, its engine, its runs.
  http.get("*/projects/:projectId/environments/:environmentId/workflows", () =>
    HttpResponse.json(workflows),
  ),
  http.get("*/projects/:projectId/environments/:environmentId/engine", () =>
    HttpResponse.json(engine),
  ),
  http.get("*/projects/:projectId/environments/:environmentId/runs", () => HttpResponse.json(runs)),
  http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () =>
    HttpResponse.json(run),
  ),
);

const sidebarOf = (screen: Awaited<ReturnType<typeof renderApp>>) =>
  screen.getByRole("navigation", { name: "Navigation" });

describe("the console in the sidebar", () => {
  it("puts the pages of an environment under « Console », its picker first", async () => {
    const screen = await renderApp("/projects/boutique/environments/local/runs");
    const sidebar = sidebarOf(screen);

    await expect.element(sidebar.getByText("Console", { exact: true })).toBeVisible();
    await expect
      .element(sidebar.getByRole("button", { name: "Local, environnement de la console" }))
      .toBeVisible();
    await expect
      .element(sidebar.getByRole("link", { name: "Événements" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/events");
    await expect
      .element(sidebar.getByRole("link", { name: "Réglages de Local" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/settings");
    // How it is doing, then in the order of a chain: what runs, what links them, what they keep,
    // how it is set.
    const names = [...sidebar.element().querySelectorAll("a")].map(
      (link) => link.getAttribute("aria-label") ?? link.textContent,
    );
    const from = names.indexOf("Tableau de bord");
    expect(names.slice(from, from + 8)).toEqual([
      "Tableau de bord",
      "Monitoring",
      "Flux",
      "Workflows",
      "Runs",
      "Événements",
      "Base de données",
      "Réglages de Local",
    ]);
  });

  it("opens a project on Dev when none of its environments was visited", async () => {
    const screen = await renderApp("/projects/boutique");
    const sidebar = sidebarOf(screen);

    await expect
      .element(sidebar.getByRole("button", { name: "Dev, environnement de la console" }))
      .toBeVisible();
    await expect
      .element(sidebar.getByRole("link", { name: "Tableau de bord" }))
      .toHaveAttribute("href", "/projects/boutique/environments/dev");
  });

  it("falls back on the first environment of a project without Dev", async () => {
    worker.use(getListProjectsMockHandler({ projects: [project] }));
    const screen = await renderApp("/projects/boutique");

    await expect
      .element(
        sidebarOf(screen).getByRole("button", { name: "Local, environnement de la console" }),
      )
      .toBeVisible();
  });

  // The editor has no environment: the sidebar of a page without a project kept the project of the
  // last environment opened (test of 2026-12-16).
  it("remembers the project whose pages are open, without an environment", async () => {
    setPreferences({ lastPlace: { project: "autre", environment: "production" } });
    await renderApp("/projects/boutique/settings", { keepPreferences: true });
    await expect
      .poll(() => getPreferences().lastPlace)
      .toEqual({ project: "boutique", environment: expect.any(String) });
  });

  it("keeps the environment visited last on the pages of the project", async () => {
    const screen = await renderApp("/projects/boutique/environments/production");
    const sidebar = sidebarOf(screen);
    await expect
      .element(sidebar.getByRole("button", { name: "Production, environnement de la console" }))
      .toBeVisible();
    await expect.poll(() => getPreferences().lastPlace?.environment).toBe("production");

    await sidebar.getByRole("link", { name: "Vue du projet" }).click();

    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await expect
      .element(sidebar.getByRole("button", { name: "Production, environnement de la console" }))
      .toBeVisible();
  });

  // A visit to Production turned the test mode of the editor to it, which has none (first pass
  // of the staging test of 2026-12-13): the environment tested last is kept apart.
  it("keeps apart the environment with a test mode visited last, which Production is not", async () => {
    const screen = await renderApp("/projects/boutique/environments/dev");
    await expect
      .poll(() => getPreferences().lastTested)
      .toEqual({
        project: "boutique",
        environment: "dev",
      });

    await screen.router.navigate({
      to: "/projects/$project/environments/$environment",
      params: { project: "boutique", environment: "production" },
    });
    await expect.poll(() => getPreferences().lastPlace?.environment).toBe("production");
    expect(getPreferences().lastTested).toEqual({ project: "boutique", environment: "dev" });
  });

  it("goes to the same page in the environment picked, to its dashboard from a project page", async () => {
    const screen = await renderApp("/projects/boutique/environments/local/runs");
    const sidebar = sidebarOf(screen);

    await sidebar.getByRole("button", { name: "Local, environnement de la console" }).click();
    const menu = screen.getByRole("menu");
    await expect.element(menu.getByRole("menuitem", { name: /Local/ })).toMatchTextContent(/Local/);
    await expect
      .element(
        menu.getByRole("menuitem", { name: /Local/ }).getByLabelText("Environnement courant"),
      )
      .toBeVisible();
    await menu.getByRole("menuitem", { name: "Production" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/production/runs");

    await sidebar.getByRole("link", { name: "Vue du projet" }).click();
    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await sidebar.getByRole("button", { name: "Production, environnement de la console" }).click();
    await screen.getByRole("menu").getByRole("menuitem", { name: "Dev" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/dev");
  });

  it("goes from a run to the runs of the environment picked: a run is in one environment only", async () => {
    const screen = await renderApp(`/projects/boutique/environments/local/runs/${RUN}`);
    const sidebar = sidebarOf(screen);

    await sidebar.getByRole("button", { name: "Local, environnement de la console" }).click();
    await screen.getByRole("menu").getByRole("menuitem", { name: "Production" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/production/runs");
  });
});
