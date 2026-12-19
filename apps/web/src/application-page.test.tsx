import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getReadApplicationRoutesQueryKey } from "#src/api/generated/api";
import {
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadApplicationLogsMockHandler,
  getReadApplicationMetricsMockHandler,
  getReadApplicationRoutesMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
  getReadEnvironmentRunStatsMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { POLL_MS } from "#src/lib/polling";
import {
  apiRoutes,
  health,
  LOCAL,
  MAIN_API,
  PROJECT,
  project,
  workflows,
} from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

const SITE = "0198f0b2-0000-7000-8000-0000000000a9";

/** Boutique: its API in Local and Production, its site in Local only. */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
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

const worker = mockApi(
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
    await screen.getByRole("tab", { name: /^Workflows/ }).click();
    await expect
      .element(screen.getByRole("table", { name: "Workflows" }).getByText("fulfill-order"))
      .toBeVisible();
  });

  it("lists its failures as its tables file them: the root first, then each module", async () => {
    const event = (slug: string, name: string, module?: string) => ({
      slug,
      name,
      ...(module ? { module } : {}),
      version: 1,
      inRequest: false,
      versions: [
        {
          version: 1,
          trigger: { type: "event" as const, event: "order.created" },
          emits: [],
          waits: [],
        },
      ],
    });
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
              serves: { root: true, modules: ["orders"] },
              // By slug, the chain puts fulfill-order first; it lives in a module.
              workflows: [
                event("fulfill-order", "Préparer la commande", "orders"),
                event("ship-order", "Expédier la commande"),
              ],
              events: [],
            },
          },
        ],
      }),
      getListEnvironmentWorkflowsMockHandler({
        workflows: workflows.workflows.map((item) =>
          item.slug === "ship-order" ? { ...item, recent: { ...item.recent!, failed: 1 } } : item,
        ),
      }),
    );
    const screen = await renderApp(api);
    const failures = screen.getByRole("region", { name: "Échecs" }).getByRole("link");

    await expect.element(failures.nth(1)).toBeVisible();
    expect(failures.elements().map((link) => link.textContent)).toEqual([
      expect.stringMatching(/^ship-order/),
      expect.stringMatching(/^fulfill-order/),
    ]);
  });

  it("puts each part of an API in a tab, the chosen one in its address, the arrows and Enter going from one to the next", async () => {
    const screen = await renderApp(api);
    const overview = screen.getByRole("tab", { name: "Aperçu" });
    await expect.element(overview).toHaveAttribute("aria-selected", "true");

    await screen.getByRole("tab", { name: /^Workflows/ }).click();
    await expect.poll(() => screen.router.state.location.search).toEqual({ tab: "workflows" });
    // The arrows go to the next tab; Enter shows it, as its part may read what it shows.
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(screen.getByRole("tab", { name: /^Routes/ })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("tab", { name: /^Routes/ }))
      .toHaveAttribute("aria-selected", "true");
    await expect.poll(() => screen.router.state.location.search).toEqual({ tab: "routes" });

    await screen.getByRole("tab", { name: "Aperçu" }).click();
    await expect.poll(() => screen.router.state.location.search).toEqual({});
    // A part it has not: its overview.
    const again = await renderApp(`${api}?tab=nothing`);
    await expect
      .element(again.getByRole("tab", { name: "Aperçu" }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("lists the routes of an API, each opening on how to call it and the workflow it starts", async () => {
    worker.use(
      getReadApplicationRoutesMockHandler(apiRoutes),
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
                  slug: "pay-order",
                  name: "Payer une commande",
                  version: 1,
                  inRequest: true,
                  versions: [
                    {
                      version: 1,
                      // As the definition writes it: the route is the same.
                      trigger: { type: "http", method: "POST", path: "/orders/:id/pay" },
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
    );
    const screen = await renderApp(`${api}?tab=routes`);
    const section = screen.getByRole("region", { name: "Routes" });
    // Filed by module, the root first.
    await expect.element(section.getByRole("heading", { level: 3, name: "orders" })).toBeVisible();
    expect(
      section
        .getByRole("heading", { level: 3 })
        .elements()
        .map((heading) => heading.textContent),
    ).toEqual(["racine", "orders"]);

    const pay = section.getByText("/orders/{id}/pay");
    await expect.element(pay).toBeVisible();
    await expect.element(section.getByText("/health")).toBeVisible();
    await pay.click();

    await expect.element(section.getByText("paiement", { exact: true })).toBeVisible();
    await expect
      .element(section.getByRole("link", { name: "pay-order" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/workflows/pay-order");
    const body = section.getByRole("region", { name: "Corps de POST /orders/{id}/pay" });
    await expect.element(body.getByText('un de : "card", "transfer"')).toBeVisible();
    await expect.element(body.getByText("500 caractères au plus")).toBeVisible();
    await expect
      .element(section.getByLabelText("Appel de POST /orders/{id}/pay avec curl"))
      .toHaveTextContent(
        `curl -X POST 'http://localhost:3000/orders/00000000-0000-0000-0000-000000000000/pay' \\ -H 'content-type: application/json' \\ -d '{"method":"card"}'`,
      );
  });

  it("lists the routes of the admin API apart, last, marked « système », and counts only the project's (ADR 0022)", async () => {
    worker.use(
      getReadApplicationRoutesMockHandler({
        ...apiRoutes,
        routes: [
          {
            method: "GET",
            path: "/admin/v1/meta",
            operationId: "readMeta",
            module: null,
            system: true,
            summary: null,
            description: null,
            parameters: [],
            body: null,
            responses: [{ status: "200", description: null, schema: null }],
          },
          ...apiRoutes.routes,
        ],
      }),
    );
    const screen = await renderApp(`${api}?tab=routes`);
    const section = screen.getByRole("region", { name: "Routes" });
    await expect.element(section.getByText("/admin/v1/meta")).toBeVisible();
    expect(
      section
        .getByRole("heading", { level: 3 })
        .elements()
        .map((heading) => heading.textContent),
    ).toEqual(["racine", "orders", "système"]);
    const system = section.getByRole("list", { name: "Routes système" });
    await expect.element(system.getByText("/admin/v1/meta")).toBeVisible();
    expect(system.getByText("/health").elements()).toEqual([]);
    await expect.element(screen.getByRole("tab", { name: "Routes 2" })).toBeVisible();
  });

  it("says an API that serves only the routes of the system", async () => {
    worker.use(
      getReadApplicationRoutesMockHandler({
        ...apiRoutes,
        routes: [{ ...apiRoutes.routes[0]!, path: "/admin/v1/meta", system: true }],
      }),
    );
    const screen = await renderApp(`${api}?tab=routes`);
    const section = screen.getByRole("region", { name: "Routes" });
    await expect.element(section.getByText("Elle ne sert aucune route du projet.")).toBeVisible();
    await expect.element(section.getByText("/admin/v1/meta")).toBeVisible();
  });

  it("says an API that does not document its routes", async () => {
    worker.use(
      http.get(
        "*/projects/:projectId/environments/:environmentId/applications/:applicationId/routes",
        () =>
          HttpResponse.json(
            { statusCode: 424, problem: "outdated", message: "serves no /docs-json" },
            { status: 424 },
          ),
      ),
    );
    const screen = await renderApp(`${api}?tab=routes`);

    await expect
      .element(
        screen.getByText(
          "Cette API ne sert pas la documentation de ses routes (/docs-json) : mettez à jour le code de l'outil, dans les réglages du projet.",
        ),
      )
      .toBeVisible();
  });

  it("says the descriptions could not be read in its workflows, and counts none in their tab", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/plan", () =>
        HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(`${api}?tab=workflows`);
    const section = screen.getByRole("region", { name: "Workflows" });

    await expect
      .element(section.getByRole("alert"))
      .toMatchTextContent(/Les descriptions des API n'ont pas pu se lire/);
    expect(section.getByText(/mettez à jour le code de l'outil/).elements()).toEqual([]);
    await expect.element(screen.getByRole("tab", { name: "Workflows", exact: true })).toBeVisible();
  });

  it("draws the runs of its workflows by the hour from revision 8, as the Workflows page does", async () => {
    const buckets = Array.from({ length: 24 }, (_, index) =>
      new Date(Date.parse("2026-11-09T13:00:00.000Z") + index * 3_600_000).toISOString(),
    );
    const at = (hour: number, count: number) =>
      buckets.map((_, index) => (index === hour ? count : 0));
    worker.use(
      getReadEnvironmentHealthMockHandler({
        ...local,
        environment: {
          ...(local.environment as Extract<EnvironmentHealth["environment"], { state: "up" }>),
          revision: 8,
        },
      }),
      getReadEnvironmentRunStatsMockHandler({
        from: buckets[0]!,
        to: "2026-11-10T12:30:00.000Z",
        bucket: "1h",
        buckets,
        workflows: [
          {
            slug: "fulfill-order",
            completed: at(3, 6),
            failed: at(4, 1),
            cancelled: at(0, 0),
            unfinished: at(0, 0),
          },
        ],
      }),
    );
    const screen = await renderApp(`${api}?tab=workflows`);
    const section = screen.getByRole("region", { name: "Workflows" });

    await expect
      .element(
        section.getByRole("table", { name: "Workflows" }).getByRole("img", {
          name: "Runs de fulfill-order par heure sur 24 h : 6 terminés, 1 échoué.",
        }),
      )
      .toBeVisible();
  });

  it("says when its runs by the hour could not be read, as the Workflows page does", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler({
        ...local,
        environment: {
          ...(local.environment as Extract<EnvironmentHealth["environment"], { state: "up" }>),
          revision: 8,
        },
      }),
      http.get("*/projects/:projectId/environments/:environmentId/stats/runs", () =>
        HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(`${api}?tab=workflows`);
    const section = screen.getByRole("region", { name: "Workflows" });

    await expect
      .element(
        section.getByText(
          "Les runs par heure n'ont pas pu se lire : chaque workflow montre ses comptes sans eux.",
        ),
      )
      .toBeVisible();
  });

  it("keeps its figures when a later check of the environment fails, and says so", async () => {
    let checks = 0;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () => {
        checks += 1;
        return checks === 1
          ? HttpResponse.json(local)
          : HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 });
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(api);
    await expect.element(screen.getByRole("link", { name: "12" })).toBeVisible();

    clock.advance(POLL_MS.environment);

    await expect
      .element(screen.getByText(/^L'état de l'environnement n'a pas pu être relu/))
      .toBeVisible();
    await expect.element(screen.getByRole("link", { name: "12" })).toBeVisible();
    expect(screen.getByRole("main").getByRole("alert").elements()).toEqual([]);
  });

  it("keeps its routes when they cannot be read again, and says so", async () => {
    let failing = false;
    worker.use(
      http.get(
        "*/projects/:projectId/environments/:environmentId/applications/:applicationId/routes",
        () =>
          failing
            ? HttpResponse.json(
                { statusCode: 424, problem: "unreachable", message: "did not answer" },
                { status: 424 },
              )
            : HttpResponse.json(apiRoutes),
      ),
    );
    const screen = await renderApp(`${api}?tab=routes`);
    const section = screen.getByRole("region", { name: "Routes" });
    await expect.element(section.getByText("/orders/{id}/pay")).toBeVisible();

    failing = true;
    await screen.queryClient.refetchQueries({
      queryKey: getReadApplicationRoutesQueryKey(PROJECT, LOCAL, MAIN_API),
    });

    await expect.element(section.getByText(/^Les routes n'ont pas pu être relues/)).toBeVisible();
    await expect.element(section.getByText("/orders/{id}/pay")).toBeVisible();
    expect(section.getByRole("alert").elements()).toEqual([]);
  });

  it("says a site's answer, and nothing of runs", async () => {
    const screen = await renderApp("/projects/boutique/environments/local/apps/site");

    await expect.element(screen.getByText("HTTP 200")).toBeVisible();
    expect(screen.getByRole("table", { name: "Workflows" }).elements()).toEqual([]);
  });

  it("names the framework of an API as its code says it, and gives a FastAPI one no tab of workflows (ADR 0032)", async () => {
    worker.use(
      http.get("*/projects/:projectId/applications", () =>
        HttpResponse.json({
          branch: "main",
          devBranch: null,
          problem: null,
          changed: false,
          applications: boutique.applications,
          kinds: { [MAIN_API]: "fastapi", [SITE]: "vite" },
          unrecognised: [],
        }),
      ),
      getReadEnvironmentHealthMockHandler({
        ...local,
        applications: [
          {
            ...local.applications[0]!,
            revision: 20,
            features: ["meta", "meta.app", "logs", "explicit"],
          },
          local.applications[1]!,
        ],
      }),
    );
    const screen = await renderApp(`${api}?tab=workflows`);

    await expect.element(screen.getByText("API · FastAPI")).toBeVisible();
    await expect.element(screen.getByText("apps/api", { exact: true })).toBeVisible();
    // Its overview, rather than a tab it has not.
    await expect
      .element(screen.getByRole("tab", { name: "Aperçu" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByRole("tab", { name: /^Routes/ })).toBeVisible();
    expect(screen.getByRole("tab", { name: /^Workflows/ }).elements()).toEqual([]);

    const site = await renderApp("/projects/boutique/environments/local/apps/site");
    await expect.element(site.getByText("Web · Vite")).toBeVisible();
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

describe("the measures and the log of an API on its page", () => {
  /** Local at revision 9: its API measures itself and keeps the end of its log. */
  const measuring = () => {
    worker.use(
      getReadEnvironmentHealthMockHandler({
        ...local,
        applications: [{ ...local.applications[0]!, revision: 9 }, local.applications[1]!],
      }),
      getReadApplicationMetricsMockHandler({
        instance: { id: "0198f0b2-aaaa-7000-8000-00000000beef" },
        now: "2026-11-10T12:30:00.000Z",
        startedAt: "2026-11-10T12:10:00.000Z",
        window: "1h",
        bucket: "1m",
        buckets: ["2026-11-10T12:29:00.000Z"],
        from: "2026-11-10T12:10:00.000Z",
        durationBounds: [5, 10],
        process: {
          rss: [180],
          heapUsed: [60],
          cpu: [0.1],
          eventLoopP50: [1],
          eventLoopP99: [2],
          current: { rss: 180, heapUsed: 60, cpu: 0.1, eventLoopP50: 1, eventLoopP99: 2 },
        },
        routes: [
          {
            method: "POST",
            route: "/orders",
            requests: [4],
            clientErrors: [0],
            serverErrors: [0],
            p95: [30],
            durations: { p50: 20, p95: 30, p99: 40 },
          },
        ],
        unmatched: [0],
      }),
      getReadApplicationLogsMockHandler({
        instance: { id: "0198f0b2-aaaa-7000-8000-00000000beef" },
        lines: [
          {
            seq: 1,
            time: "2026-11-10T12:20:00.000Z",
            level: "warn",
            message: "slow label printer",
            traceId: null,
            runId: null,
            text: '{"level":"warn","msg":"slow label printer"}',
            truncated: false,
          },
        ],
        first: 1,
        last: 1,
        limits: { lines: 2000, bytes: 1_048_576, line: 8192 },
      }),
    );
  };

  it("measures it in its tab « Performances », its address saying so", async () => {
    measuring();
    const screen = await renderApp(`${api}?tab=performance`);
    const section = screen.getByRole("region", { name: "Performances" });

    await expect
      .element(screen.getByRole("tab", { name: "Performances" }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(section.getByRole("img", { name: /^Mémoire, maintenant : Totale \(RSS\) 180 Mo/ }))
      .toBeVisible();
    await expect.element(section.getByRole("rowheader", { name: "POST /orders" })).toBeVisible();
    // Nothing to come any more: its resources are in their tabs.
    expect(screen.getByRole("region", { name: "Ressources" }).elements()).toEqual([]);
  });

  it("keeps the end of its log in its tab « Journaux »", async () => {
    measuring();
    const screen = await renderApp(`${api}?tab=logs`);
    const section = screen.getByRole("region", { name: "Journaux" });

    await expect.element(section.getByText("slow label printer", { exact: true })).toBeVisible();
    await expect.element(section.getByRole("cell", { name: "warn" })).toBeVisible();
  });

  it("says an API before revision 9 gives neither", async () => {
    const screen = await renderApp(`${api}?tab=performance`);

    await expect
      .element(
        screen
          .getByRole("region", { name: "Performances" })
          .getByText(/^API principale ne donne pas ses mesures : elle sert la révision \d+ de/),
      )
      .toBeVisible();
    await screen.getByRole("tab", { name: "Journaux" }).click();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Journaux" })
          .getByText(/^API principale ne donne pas ses journaux/),
      )
      .toBeVisible();
  });
});
