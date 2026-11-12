import "./styles.css";
import { describe, expect, it } from "vitest";

import {
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { health, LOCAL, MAIN_API, project, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const SITE = "0198f0b2-0000-7000-8000-0000000000a9";

/** Boutique: its API in Local and Production, its site in Local only. */
const boutique: Project = {
  ...project,
  applications: [...project.applications, { id: SITE, slug: "site", name: "Site", type: "web" }],
  environments: project.environments.map((environment) =>
    environment.id === LOCAL
      ? {
          ...environment,
          deployments: [
            ...environment.deployments,
            { applicationId: SITE, url: "http://localhost:5173", keySetAt: null },
          ],
        }
      : environment,
  ),
};

const local: EnvironmentHealth = {
  ...health,
  applications: [
    health.applications[0]!,
    {
      applicationId: SITE,
      state: "up",
      self: null,
      revision: null,
      http: { status: 200 },
      figures: null,
    },
  ],
};

mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentHealthMockHandler(({ params }) =>
    params.environmentId === LOCAL
      ? local
      : {
          ...health,
          applications: [
            {
              applicationId: MAIN_API,
              state: "refused",
              message: "The admin API refuses this key (HTTP 401)",
              self: null,
              revision: null,
              http: null,
              figures: null,
            },
          ],
          environment: { state: "unread", message: "No API answers" },
        },
  ),
  getReadEnvironmentPlanMockHandler({
    applications: [
      {
        applicationId: MAIN_API,
        source: "live",
        readAt: "2026-11-12T09:00:00.000Z",
        plan: {
          id: "api",
          port: 3000,
          serves: { root: true, modules: ["orders"] },
          workflows: [
            {
              slug: "fulfill-order",
              name: "Préparer la commande",
              version: 1,
              inRequest: false,
              versions: [
                {
                  version: 1,
                  trigger: { type: "event", event: "order.created" },
                  emits: [],
                  waits: [],
                },
              ],
            },
          ],
          events: [],
        },
      },
    ],
  }),
  getListEnvironmentWorkflowsMockHandler(workflows),
);

const api = "/projects/boutique/environments/local/apps/api";

describe("the page of an application", () => {
  it("says how an API answers, its address, its revision, what it serves", async () => {
    const screen = await renderApp(api);

    await expect
      .element(screen.getByRole("heading", { name: "API principale", level: 1 }))
      .toBeVisible();
    await expect.element(screen.getByText("http://localhost:3000")).toBeVisible();
    await expect.element(screen.getByText("API d'administration v1, révision 2")).toBeVisible();
    await expect.element(screen.getByText("Sert la racine et orders · port 3000")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Documentation (nouvel onglet)" }))
      .toHaveAttribute("href", "http://localhost:3000/docs");
  });

  it("counts what its workflows did, its tiles leading to the runs of its only workflow", async () => {
    const screen = await renderApp(api);

    const launched = screen.getByRole("link", { name: "12" });
    await expect.element(launched).toBeVisible();
    await expect
      .element(launched)
      .toHaveAttribute("href", "/projects/boutique/environments/local/runs?workflow=fulfill-order");
    await expect
      .element(screen.getByRole("table", { name: "Workflows" }).getByText("fulfill-order"))
      .toBeVisible();
  });

  it("says a site's answer, and nothing of runs", async () => {
    const screen = await renderApp("/projects/boutique/environments/local/apps/site");

    await expect.element(screen.getByText("HTTP 200")).toBeVisible();
    expect(screen.getByRole("table", { name: "Workflows" }).elements()).toEqual([]);
  });

  it("says an application not deployed in the environment, and where to add it", async () => {
    const screen = await renderApp("/projects/boutique/environments/production/apps/site");

    await expect
      .element(screen.getByText("Site n'est pas déployée dans Production."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Ajouter son adresse" }))
      .toHaveAttribute("href", "/projects/boutique/environments/production/settings#site");
  });

  it("says a refused key, and leads to where it is replaced", async () => {
    const screen = await renderApp("/projects/boutique/environments/production/apps/api");

    await expect
      .element(screen.getByRole("main").getByRole("alert"))
      .toMatchTextContent(/Clé refusée/);
    await expect
      .element(screen.getByRole("link", { name: "Remplacer la clé d'API principale" }))
      .toHaveAttribute("href", "/projects/boutique/environments/production/settings#api");
  });

  it("is reached from the sidebar, which marks it current", async () => {
    const screen = await renderApp("/projects/boutique/environments/local");
    const sidebar = screen.getByRole("navigation", { name: "Navigation" });

    await sidebar.getByRole("link", { name: /^Site/ }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/local/apps/site");
    await expect
      .element(sidebar.getByRole("link", { name: /^Site/ }))
      .toHaveAttribute("aria-current", "page");
  });

  it("says an application the project does not have", async () => {
    const screen = await renderApp("/projects/boutique/environments/local/apps/nowhere");

    await expect
      .element(screen.getByRole("heading", { name: "Application introuvable", level: 1 }))
      .toBeVisible();
  });
});
