import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
  getReadEnvironmentRunFacetsMockHandler,
  getReadEnvironmentRunMockHandler,
} from "#src/api/generated/api.msw";
import type {
  AdminRunFacets,
  EnvironmentHealth,
  EnvironmentPlan,
  Project,
} from "#src/api/generated/api.schemas";
import { databaseLink } from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";
import { engine, health, LOCAL, MAIN_API, project, run, runs, workflows } from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

const SHIPPING = "0198f0b2-0000-7000-8000-0000000000e1";
const SITE = "0198f0b2-0000-7000-8000-0000000000e2";

/** Boutique: its API and Expéditions deployed in Local, its site in Production only. */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    {
      id: SHIPPING,
      slug: "shipping",
      name: "Expéditions",
      type: "api",
      group: null,
      missingSince: null,
      upcoming: false,
    },
    {
      id: SITE,
      slug: "site",
      name: "Site",
      type: "web",
      group: null,
      missingSince: null,
      upcoming: false,
    },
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

/** Local, read by an API of revision 3: it counts the runs of a window by workflow. */
const revision3: EnvironmentHealth = {
  ...local,
  environment: {
    ...(local.environment as Extract<typeof local.environment, { state: "up" }>),
    revision: 3,
  },
};

/** What API principale says it runs: two workflows; Expéditions describes none here. */
const apiPlan: EnvironmentPlan = {
  applications: [
    {
      applicationId: MAIN_API,
      source: "live",
      readAt: "2026-11-12T09:00:00.000Z",
      plan: {
        id: "api",
        port: 3000,
        serves: { root: true, modules: [] },
        workflows: ["fulfill-order", "ship-order"].map((slug) => ({
          slug,
          name: slug,
          version: 1,
          inRequest: false,
          versions: [
            { version: 1, trigger: { type: "event", event: "order.paid" }, emits: [], waits: [] },
          ],
        })),
        events: [{ name: "order.paid", label: null }],
      },
    },
  ],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentHealthMockHandler(local),
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  getReadEnvironmentRunMockHandler(run),
);

const page = "/projects/boutique/environments/local";

describe("the dashboard of an environment", () => {
  it("says how the environment does: its applications, its failures and the workflows that failed, what is late", async () => {
    const screen = await renderApp(page);
    const band = screen.getByRole("region", { name: "Santé" });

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
          .getByRole("region", { name: "Santé" })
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
    const runsSection = screen.getByRole("region", { name: "Runs" });

    await runsSection.getByText("Par application").click();

    // Its active runs, then those launched and those failed in 24 h.
    const row = runsSection.getByRole("row").filter({ hasText: "API principale" });
    await expect.element(row).toHaveTextContent("API principale3122");
  });

  it("leaves the Flux to its own page, and shows no « Ressources » to come", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("region", { name: "Applications" })).toBeVisible();

    expect(screen.getByRole("region", { name: "Flux" }).elements()).toEqual([]);
    expect(screen.getByRole("region", { name: "Ressources" }).elements()).toEqual([]);
    expect(screen.getByText("Ouvrir le flux").elements()).toEqual([]);
  });

  it("counts what each API's workflows did in three tiles, each against the day before", async () => {
    const asked: URLSearchParams[] = [];
    worker.use(
      getReadEnvironmentHealthMockHandler(revision3),
      getReadEnvironmentPlanMockHandler(apiPlan),
      getReadEnvironmentRunFacetsMockHandler(({ request }): AdminRunFacets => {
        const search = new URL(request.url).searchParams;
        asked.push(search);
        // Another application's workflow counts for it, not for API principale.
        return search.get("status") === "failed"
          ? {
              status: { failed: 9 },
              workflow: { "fulfill-order": 4, "label-order": 5 },
              version: {},
            }
          : {
              status: {},
              workflow: { "fulfill-order": 7, "ship-order": 2, "label-order": 40 },
              version: {},
            };
      }),
    );
    const screen = await renderApp(page);
    const api = screen.getByRole("region", { name: "Applications" }).getByRole("listitem").nth(0);
    const tile = (label: string) =>
      api.getByRole("term").filter({ hasText: label }).element().parentElement!;

    // Its 12 runs and 2 failures of the last 24 h: 9 and 4 the 24 h before.
    await expect.element(api.getByText("+3 sur la veille")).toBeVisible();
    expect(tile("Lancés 24").textContent).toBe("Lancés 24 h12+3 sur la veille");
    expect(tile("Échecs 24").textContent).toBe("Échecs 24 h2−2 sur la veille");
    expect(tile("Actifs").textContent).toBe("Actifs3en ce moment");
    // Fewer failures than the day before: in the colour of a success.
    expect(api.getByText("−2 sur la veille").element().className).toContain(
      "text-status-completed",
    );
    await expect.element(api.getByText(/^Dernier échec /)).toBeVisible();
    // The 24 h before the last 24 h of the check, by their start.
    for (const search of asked) {
      expect(search.get("from")).toBe("2026-11-08T10:00:00.000Z");
      expect(search.get("to")).toBe("2026-11-09T10:00:00.000Z");
    }
    // The runs started, and those of them that failed.
    expect(new Set(asked.map((search) => search.get("status")))).toEqual(new Set(["failed", null]));
  });

  it("colours more failures than the day before as a failure, and says a count that did not move", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(revision3),
      getReadEnvironmentPlanMockHandler(apiPlan),
      getReadEnvironmentRunFacetsMockHandler(({ request }) => ({
        status: {},
        workflow: {
          "fulfill-order": new URL(request.url).searchParams.get("status") === "failed" ? 1 : 12,
        },
        version: {},
      })),
    );
    const screen = await renderApp(page);
    const api = screen.getByRole("region", { name: "Applications" }).getByRole("listitem").nth(0);

    // The runs started: as many as the day before, in neither colour.
    await expect.element(api.getByText("comme la veille")).toBeVisible();
    expect(api.getByText("comme la veille").element().className).not.toContain("status");
    expect(api.getByText("+1 sur la veille").element().className).toContain("text-status-failed");
  });

  it("compares with nothing when the project cannot count the runs of a window: before revision 3", async () => {
    let read = false;
    worker.use(
      getReadEnvironmentPlanMockHandler(apiPlan),
      http.get("*/projects/:projectId/environments/:environmentId/runs/facets", () => {
        read = true;
        return HttpResponse.json({ status: {}, workflow: {}, version: {} });
      }),
    );
    const screen = await renderApp(page);
    const api = screen.getByRole("region", { name: "Applications" }).getByRole("listitem").nth(0);

    await expect.element(api.getByText("en ce moment")).toBeVisible();
    expect(api.getByText(/la veille/).elements()).toEqual([]);
    expect(read).toBe(false);
  });

  it("compares with nothing when the counts of the day before cannot be read", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(revision3),
      getReadEnvironmentPlanMockHandler(apiPlan),
      http.get("*/projects/:projectId/environments/:environmentId/runs/facets", () =>
        HttpResponse.json({ statusCode: 502, message: "down" }, { status: 502 }),
      ),
    );
    const screen = await renderApp(page);
    const api = screen.getByRole("region", { name: "Applications" }).getByRole("listitem").nth(0);

    await expect.element(api.getByText("12")).toBeVisible();
    expect(api.getByText(/la veille/).elements()).toEqual([]);
  });

  it("tells the outbox late from the same wait as the page of the database: not at 20 s", async () => {
    const up = health.environment as Extract<EnvironmentHealth["environment"], { state: "up" }>;
    worker.use(
      getReadEnvironmentHealthMockHandler({
        ...health,
        environment: {
          ...up,
          outbox: { pending: 2, oldest: new Date(Date.now() - 20_000).toISOString() },
        },
      }),
      // The engine's own clock, which its panel reads its delays by.
      getReadEnvironmentEngineMockHandler({
        ...engine,
        now: "2026-11-10T12:00:00.000Z",
        outbox: { pending: 2, oldest: "2026-11-10T11:59:40.000Z" },
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("region", { name: "Santé" }).getByText("rien en retard"))
      .toBeVisible();

    await screen.router.navigate(
      databaseLink({ project: "boutique", environment: "local" }, "engine"),
    );
    const engineRegion = screen.getByRole("region", { name: "Moteur" });
    await expect
      .element(engineRegion.getByText("la plus vieille il y a 20 secondes"))
      .toBeVisible();
    expect(engineRegion.getByText("en retard", { exact: true }).elements()).toEqual([]);
  });

  it("leads from an outbox that waits to the engine, on its tab of the database page", async () => {
    const up = health.environment as Extract<EnvironmentHealth["environment"], { state: "up" }>;
    worker.use(
      getReadEnvironmentHealthMockHandler({
        ...health,
        environment: {
          ...up,
          outbox: { pending: 2, oldest: new Date(Date.now() - 3 * 60_000).toISOString() },
        },
      }),
    );
    const screen = await renderApp(page);

    await screen
      .getByRole("region", { name: "Santé" })
      .getByRole("link", { name: "La base de données" })
      .click();

    await expect.element(screen.getByRole("region", { name: "Moteur" })).toBeVisible();
    await expect
      .element(screen.getByRole("tab", { name: "Moteur" }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("keeps the dashboard when the environment could not be checked again, and says so", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(local),
      ),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const band = screen.getByRole("region", { name: "Santé" });
    await expect.element(band.getByText("1 sur 2 répondent")).toBeVisible();

    down = true;
    const notice = screen
      .getByRole("status")
      .filter({ hasText: "L'état de l'environnement n'a pas pu être relu" });
    await clock.until(() => notice.query(), POLL_MS.environment);

    // Shown as it was: its health, its runs; not the panel of a dashboard that never loaded.
    await expect.element(band.getByText("1 sur 2 répondent")).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "Runs" })).toBeVisible();
    expect(
      screen.getByRole("alert").filter({ hasText: "L'outil n'a pas pu vérifier" }).elements(),
    ).toEqual([]);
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
    const band = screen.getByRole("region", { name: "Santé" });

    await expect.element(band.getByText("Applications")).toBeVisible();
    expect(band.getByText("Échecs").elements()).toEqual([]);
    expect(screen.getByRole("region", { name: "Runs" }).elements()).toEqual([]);
  });
});
