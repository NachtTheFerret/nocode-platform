import "./styles.css";
import { describe, expect, it } from "vitest";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { engine, health, LOCAL, MAIN_API, project, runs, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const SHIPPING = "0198f0b2-0000-7000-8000-0000000000e1";
const SITE = "0198f0b2-0000-7000-8000-0000000000e2";

/** Boutique: its API and Expéditions deployed in Local, its site in Production only. */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    { id: SHIPPING, slug: "shipping", name: "Expéditions", type: "api" },
    { id: SITE, slug: "site", name: "Site", type: "web" },
  ],
  environments: project.environments.map((environment) =>
    environment.id === LOCAL
      ? {
          ...environment,
          deployments: [
            ...environment.deployments,
            { applicationId: SHIPPING, url: "http://localhost:3001", keySetAt: null },
          ],
        }
      : environment,
  ),
};

/** Local: its API answers, Expéditions refuses its key; a workflow late, three runs failed. */
const local: EnvironmentHealth = {
  ...health,
  applications: [
    health.applications[0]!,
    {
      applicationId: SHIPPING,
      state: "refused",
      message: "The admin API refuses this key (HTTP 401)",
      self: null,
      revision: null,
      http: null,
      figures: null,
    },
  ],
  environment: {
    ...(health.environment as Extract<EnvironmentHealth["environment"], { state: "up" }>),
    overdue: {
      runs: 1,
      oldest: "2026-11-10T08:00:00.000Z",
      workflows: [{ slug: "send-invoice", runs: 1, oldest: "2026-11-10T08:00:00.000Z" }],
    },
  },
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentHealthMockHandler(local),
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
);

const page = "/projects/boutique/environments/local";

describe("the dashboard of an environment", () => {
  it("says how the environment does: its applications, its failures and the workflows that failed, what is late", async () => {
    const screen = await renderApp(page);
    const band = screen.getByRole("region", { name: "Santé de Local" });

    await expect.element(band.getByText("1 sur 2 répondent")).toBeVisible();
    await expect.element(band.getByText("2 en 24 h")).toBeVisible();
    await expect.element(band.getByText("1 run en retard")).toBeVisible();
    await expect.element(band.getByText("send-invoice")).toBeVisible();
    await expect
      .element(band.getByRole("link", { name: "Tous les échecs" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/runs?status=failed");
  });

  it("names the workflows that failed lately, a few and the count of the rest", async () => {
    worker.use(
      getListEnvironmentWorkflowsMockHandler({
        workflows: ["fulfill-order", "label-order", "send-invoice", "refund-order"].map((slug) => ({
          ...workflows.workflows[0]!,
          slug,
          recent: { hours: 24, since: null, runs: 4, failed: 1 },
        })),
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen
          .getByRole("region", { name: "Santé de Local" })
          .getByText("fulfill-order, label-order et 2 autres"),
      )
      .toBeVisible();
  });

  it("shows each application in it: how it answers, its address, what its workflows did", async () => {
    const screen = await renderApp(page);
    const cards = screen.getByRole("region", { name: "Applications" });
    const api = cards.getByRole("listitem").nth(0);
    const shipping = cards.getByRole("listitem").nth(1);

    await expect.element(api.getByText("Répond")).toBeVisible();
    await expect.element(api.getByText("http://localhost:3000")).toBeVisible();
    await expect.element(api.getByText("12")).toBeVisible();
    await expect.element(shipping.getByText("Clé refusée", { exact: true })).toBeVisible();
    await expect
      .element(shipping.getByRole("link", { name: "Remplacer la clé d'Expéditions" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/settings#shipping");
    // Site is not deployed in Local: its card says so and leads to where it is added.
    await expect
      .element(cards.getByRole("listitem").nth(2).getByText("Non déployée dans Local."))
      .toBeVisible();
  });

  it("breaks the runs down by application, in a section that opens", async () => {
    const screen = await renderApp(page);
    const runsSection = screen.getByRole("region", { name: "Runs de Local" });

    await runsSection.getByText("Par application").click();

    // Its active runs, then those launched and those failed in 24 h.
    const row = runsSection.getByRole("row").filter({ hasText: "API principale" });
    await expect.element(row).toHaveTextContent("API principale3122");
  });

  it("counts what the Flux will draw, from the descriptions of the APIs", async () => {
    worker.use(
      getReadEnvironmentPlanMockHandler({
        applications: [
          {
            applicationId: MAIN_API,
            source: "live",
            readAt: "2026-11-12T09:00:00.000Z",
            plan: {
              id: "api",
              port: 3000,
              serves: { root: true, modules: [] },
              workflows: [
                {
                  slug: "fulfill-order",
                  name: "Préparer la commande",
                  version: 1,
                  inRequest: false,
                  versions: [],
                },
              ],
              events: [
                { name: "order.created", label: null },
                { name: "order.paid", label: null },
              ],
            },
          },
        ],
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen
          .getByRole("region", { name: "Flux" })
          .getByText("1 application décrite · 1 workflow · 2 événements"),
      )
      .toBeVisible();
  });

  it("says nothing of runs where no API is deployed", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler({
        ...health,
        applications: [],
        environment: { state: "none" },
      }),
    );
    const screen = await renderApp(page);
    const band = screen.getByRole("region", { name: "Santé de Local" });

    await expect.element(band.getByText("Applications")).toBeVisible();
    expect(band.getByText("Échecs").elements()).toEqual([]);
    expect(screen.getByRole("region", { name: "Runs de Local" }).elements()).toEqual([]);
  });
});
