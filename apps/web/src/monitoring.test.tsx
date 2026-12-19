import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser } from "vitest/browser";

import {
  getListHiddenStatsMockHandler,
  getListProjectsMockHandler,
  getReadApplicationLogsMockHandler,
  getReadApplicationMetricsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentRunStatsMockHandler,
} from "#src/api/generated/api.msw";
import type {
  AdminLogs,
  AdminMetrics,
  AdminRunStats,
  Environment,
  EnvironmentHealth,
  Project,
} from "#src/api/generated/api.schemas";
import { unverified } from "#src/lib/environment";
import { PREFERENCES_KEY } from "#src/lib/preferences";
import { health, LOCAL, MAIN_API, PRODUCTION, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const DEV = "0198f0b2-0000-7000-8000-0000000000e1";
const STAGING = "0198f0b2-0000-7000-8000-0000000000e2";
const SITE = "0198f0b2-0000-7000-8000-0000000000e3";

const local = project.environments[0]!;
const environment = (id: string, slug: string, name: string, rest: Partial<Environment>) => ({
  ...local,
  id,
  slug,
  name,
  ...rest,
});

/**
 * Boutique and its four environments: Local reads its API and deploys no site, Dev deploys
 * nothing yet, Staging does not answer, Production refuses the key of its API while its site
 * answers.
 */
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
  environments: [
    environment(LOCAL, "local", "Local", { color: "green" }),
    environment(DEV, "dev", "Dev", { color: "teal", deployments: [] }),
    environment(STAGING, "staging", "Staging", { color: "slate", protected: true }),
    environment(PRODUCTION, "production", "Production", {
      protected: true,
      deployments: [
        { applicationId: MAIN_API, url: "https://api.boutique.fr", keySetAt: null },
        { applicationId: SITE, url: "https://boutique.fr", keySetAt: null },
      ],
    }),
  ],
};

const up = health.environment as Extract<EnvironmentHealth["environment"], { state: "up" }>;

/** Local at revision 8 of the admin API: it counts its runs by the hour. It says its commit too. */
const counted: EnvironmentHealth = {
  ...health,
  applications: [
    {
      ...health.applications[0]!,
      revision: 8,
      commit: "4e1f0c2a9b8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f",
      instances: 2,
    },
  ],
  environment: {
    ...up,
    revision: 8,
    runs: { pending: 1, running: 2, sleeping: 3, waiting: 4, paused: 2, failed: 9 },
    overdue: { runs: 2, oldest: "2026-11-10T08:00:00.000Z", workflows: [] },
    lastFailedAt: "2026-11-10T09:00:00.000Z",
  },
};

const healths: Record<string, EnvironmentHealth> = {
  [LOCAL]: counted,
  [DEV]: { ...health, applications: [], environment: { state: "none" } },
  [STAGING]: {
    ...health,
    applications: [
      {
        applicationId: MAIN_API,
        state: "unreachable",
        message: "No answer in 5 s",
        self: null,
        revision: null,
        http: null,
        figures: null,
      },
    ],
    environment: { state: "unread", message: "No API answers" },
  },
  [PRODUCTION]: {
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
      {
        applicationId: SITE,
        state: "up",
        self: null,
        revision: null,
        http: { status: 200 },
        figures: null,
      },
    ],
    environment: { state: "unread", message: "No API answers" },
  },
};

const HOUR = 3_600_000;
const FROM = "2026-11-09T13:00:00.000Z";
const BUCKETS = Array.from({ length: 24 }, (_, index) =>
  new Date(Date.parse(FROM) + index * HOUR).toISOString(),
);
/** 24 hours, zero but where `values` says. */
const hours = (values: Record<number, number> = {}) =>
  BUCKETS.map((_, index) => values[index] ?? 0);

/**
 * The last 24 hours of Local: fulfill-order fails 7 times in 107 runs that ended, ship-order
 * never in 16, label-order did not run.
 */
const day: AdminRunStats = {
  from: FROM,
  to: "2026-11-10T12:30:00.000Z",
  bucket: "1h",
  buckets: BUCKETS,
  workflows: [
    {
      slug: "ship-order",
      completed: hours({ 14: 16 }),
      failed: hours(),
      cancelled: hours(),
      unfinished: hours(),
    },
    {
      slug: "fulfill-order",
      completed: hours({ 14: 100 }),
      failed: hours({ 14: 5, 20: 2 }),
      cancelled: hours(),
      unfinished: hours({ 23: 3 }),
    },
    {
      slug: "label-order",
      completed: hours(),
      failed: hours(),
      cancelled: hours(),
      unfinished: hours(),
    },
  ],
};

const asked: URL[] = [];
const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentHealthMockHandler(({ params }) => healths[params.environmentId as string]!),
  getReadEnvironmentRunStatsMockHandler(({ request }) => {
    asked.push(new URL(request.url));
    return day;
  }),
);

const pageOf = (environment: string) => `/projects/boutique/environments/${environment}/monitoring`;

/** A panel of the page, by its heading. */
const panelOf = (screen: Awaited<ReturnType<typeof renderApp>>, name: string) =>
  screen.getByRole("main").getByRole("region", { name, exact: true });

/** The search of the address a link leads to. */
const searchOf = (link: { element(): Element }) =>
  new URL(link.element().getAttribute("href")!, location.origin).searchParams;

/** A share as the page writes it, with the space French puts before « % ». */
const percent = (share: number) =>
  new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1 }).format(share);

/** The text of each cell of each row of a table's body, as it shows: hidden cells left out. */
const cellsOf = (table: { element(): Element }) =>
  [...table.element().querySelectorAll("tbody tr")].map((row) =>
    [...row.children]
      .filter((cell) => cell.checkVisibility())
      .map((cell) => (cell as HTMLElement).innerText.trim()),
  );

describe("the monitoring of an environment", () => {
  it("shows the environment of its address alone, in its own words", async () => {
    const screen = await renderApp(pageOf("local"));
    const main = screen.getByRole("main");

    await expect.element(main.getByRole("heading", { name: "Monitoring", level: 1 })).toBeVisible();
    await expect.element(main.getByText(/^Les applications de Local, relues/)).toBeVisible();
    // Its panels, once each: nothing of the other environments.
    for (const name of ["Applications", "En ce moment", "Runs par heure, 24 h"]) {
      await expect.element(panelOf(screen, name)).toBeVisible();
    }
    await expect
      .element(panelOf(screen, "Échecs par workflow, 24 h").getByRole("table"))
      .toBeVisible();
    expect(main.getByRole("table").elements()).toHaveLength(2);
    await expect
      .element(panelOf(screen, "Applications").getByRole("cell", { name: "http://localhost:3000" }))
      .toBeVisible();
  });

  it("details each application: its state, its address, and what its check says", async () => {
    const screen = await renderApp(pageOf("production"));
    const table = panelOf(screen, "Applications").getByRole("table");

    await expect.element(table.getByRole("link", { name: "Site" })).toBeVisible();
    expect(cellsOf(table)).toEqual([
      [
        "API principale",
        "Clé refusée",
        "https://api.boutique.fr",
        "Clé refusée : vérifiez la clé ADMIN_API_KEY\nThe admin API refuses this key (HTTP 401)",
      ],
      ["Site", "Répond", "https://boutique.fr", "HTTP 200"],
    ]);
    await expect
      .element(table.getByRole("link", { name: "API principale" }))
      .toHaveAttribute("href", "/projects/boutique/environments/production/apps/api");
  });

  it("puts the state and the address of each application under its name on a phone", async () => {
    await browser.viewport(390, 844);
    onTestFinished(() => browser.viewport(1280, 800));
    const screen = await renderApp(pageOf("production"));
    const table = panelOf(screen, "Applications").getByRole("table");

    await expect.element(table.getByRole("link", { name: "Site" })).toBeVisible();
    expect(
      table
        .getByRole("columnheader")
        .elements()
        .map((cell) => cell.textContent),
    ).toEqual(["Application", "Détail"]);
    expect(cellsOf(table)).toEqual([
      [
        "API principale\nClé refusée\nhttps://api.boutique.fr",
        "Clé refusée : vérifiez la clé ADMIN_API_KEY\nThe admin API refuses this key (HTTP 401)",
      ],
      ["Site\nRépond\nhttps://boutique.fr", "HTTP 200"],
    ]);
  });

  it("says the revision an API serves, the commit it runs and its processes, and leads to the settings of an application not deployed", async () => {
    const screen = await renderApp(pageOf("local"));
    const table = panelOf(screen, "Applications").getByRole("table");

    await expect.element(table.getByRole("link", { name: "API principale" })).toBeVisible();
    expect(cellsOf(table)).toEqual([
      [
        "API principale",
        "Répond",
        "http://localhost:3000",
        "Révision 8 de l'API d'administration · commit 4e1f0c2 · 2 instances en marche",
      ],
      ["Site", "Non déployée", "Ajouter son adresse", ""],
    ]);
    await expect
      .element(table.getByRole("link", { name: "Ajouter l'adresse de Site" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/settings#site");
  });

  it("counts what the runs wait for now, each count leading to them", async () => {
    const screen = await renderApp(pageOf("local"));
    const now = panelOf(screen, "En ce moment");

    // A paused run is not finished: counted, and in the runs it leads to.
    const unfinished = now.getByRole("link", { name: "12 runs pas finis" });
    await expect.element(unfinished).toHaveTextContent("12");
    expect(searchOf(unfinished).get("status")).toBe("pending,running,sleeping,waiting,paused");
    await expect
      .element(now.getByRole("link", { name: "2 runs en retard" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/workflows?show=late");
    await expect.element(now.getByText("Dernier échec")).toBeVisible();
    await expect
      .element(now.getByRole("time"))
      .toHaveAttribute("datetime", "2026-11-10T09:00:00.000Z");
  });

  it("counts the blocked runs among those not finished, and leads to them from revision 13", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(() => ({
        ...counted,
        environment: { ...up, revision: 13, runs: { running: 1, blocked: 2 }, lastFailedAt: null },
      })),
    );
    const screen = await renderApp(pageOf("local"));
    const now = panelOf(screen, "En ce moment");

    const unfinished = now.getByRole("link", { name: "3 runs pas finis" });
    await expect.element(unfinished).toBeVisible();
    expect(searchOf(unfinished).get("status")).toBe(
      "pending,running,sleeping,waiting,paused,blocked",
    );
  });

  it("leads nowhere from a count at zero, and to all the runs before revision 3", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(() => ({
        ...counted,
        environment: { ...up, revision: 2, runs: { running: 1 }, lastFailedAt: null },
      })),
    );
    const screen = await renderApp(pageOf("local"));
    const now = panelOf(screen, "En ce moment");

    await expect
      .element(now.getByRole("link", { name: "1 run pas fini" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/runs");
    await expect.element(now.getByRole("link", { name: /en retard/ })).not.toBeInTheDocument();
    await expect.element(now.getByText("Aucun", { exact: true })).toBeVisible();
  });

  it("draws the runs of the last 24 hours by the hour, from a window that starts on an hour", async () => {
    asked.length = 0;
    const screen = await renderApp(pageOf("local"));
    const runs = panelOf(screen, "Runs par heure, 24 h");

    await expect
      .element(runs.getByRole("img", { name: /^Lancements sur les dernières 24 h : 126 runs/ }))
      .toBeVisible();
    const query = asked[0]!.searchParams;
    expect(query.get("bucket")).toBe("1h");
    const from = new Date(query.get("from")!);
    expect(from.getMinutes()).toBe(0);
    const before = Date.now() - from.getTime();
    expect(before).toBeGreaterThan(23 * HOUR);
    expect(before).toBeLessThanOrEqual(24 * HOUR);
    // One read for both panels.
    await expect.element(panelOf(screen, "Échecs par workflow, 24 h")).toBeVisible();
    expect(new Set(asked.map((url) => url.search)).size).toBe(1);
  });

  it("counts the runs of the day without the workflows hidden from the statistics, and says so (ADR 0022)", async () => {
    worker.use(getListHiddenStatsMockHandler({ workflows: ["fulfill-order"] }));
    const screen = await renderApp(pageOf("local"));
    const runs = panelOf(screen, "Runs par heure, 24 h");

    await expect
      .element(runs.getByRole("img", { name: /^Lancements sur les dernières 24 h : 16 runs/ }))
      .toBeVisible();
    await expect
      .element(runs.getByText("Sans fulfill-order, masqué des statistiques."))
      .toBeVisible();
  });

  it("lists the workflows that ran by their failures, each leading to its failed runs", async () => {
    const screen = await renderApp(pageOf("local"));
    const table = panelOf(screen, "Échecs par workflow, 24 h").getByRole("table");

    await expect.element(table.getByRole("link", { name: /^7 échecs/ })).toBeVisible();
    expect(cellsOf(table)).toEqual([
      ["fulfill-order", "110", "7", percent(7 / 107)],
      ["ship-order", "16", "0", percent(0)],
    ]);
    // None from a workflow that did not fail.
    expect(table.getByRole("link").elements()).toHaveLength(1);
    const link = table.getByRole("link", { name: "7 échecs de fulfill-order en 24 h" });
    expect(Object.fromEntries(searchOf(link))).toEqual({
      workflow: "fulfill-order",
      status: "failed",
      since: FROM,
    });
  });

  it("keeps the failures it read when a reading again fails, and says they are old", async () => {
    const screen = await renderApp(pageOf("local"));
    const failures = panelOf(screen, "Échecs par workflow, 24 h");
    await expect.element(failures.getByRole("link", { name: /^7 échecs/ })).toBeVisible();

    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/stats/runs", () =>
        HttpResponse.json({ message: "down" }, { status: 500 }),
      ),
    );
    await screen.queryClient.refetchQueries({
      predicate: (query) => String(query.queryKey[0]).includes("/stats/runs"),
    });

    await expect
      .element(
        failures.getByText(
          /Les échecs n.ont pas pu être relus : ils sont montrés tels qu.ils étaient/,
        ),
      )
      .toBeVisible();
    await expect.element(failures.getByRole("link", { name: /^7 échecs/ })).toBeVisible();
  });

  it("says a day with no run", async () => {
    worker.use(
      getReadEnvironmentRunStatsMockHandler({
        ...day,
        workflows: day.workflows.map((workflow) => ({
          ...workflow,
          completed: hours(),
          failed: hours(),
          unfinished: hours(),
        })),
      }),
    );
    const screen = await renderApp(pageOf("local"));

    await expect
      .element(panelOf(screen, "Runs par heure, 24 h").getByText(/^Aucun run lancé sur/))
      .toBeVisible();
    await expect
      .element(panelOf(screen, "Échecs par workflow, 24 h").getByText("Aucun run lancé en 24 h."))
      .toBeVisible();
  });

  it.each([
    ["dev", "Aucune API déployée : pas de runs à compter."],
    ["staging", "Aucune API ne répond : les runs ne se lisent pas."],
    [
      "local",
      "Le projet ne compte pas ses runs dans le temps : il sert la révision 7 de l'API d'administration. Mettez à jour le code de l'outil, dans les réglages du projet, pour avoir la révision 8.",
    ],
  ])(
    "says why %s gives no runs by the hour, and asks none before revision 8",
    async (slug, words) => {
      asked.length = 0;
      worker.use(
        getReadEnvironmentHealthMockHandler(({ params }) =>
          params.environmentId === LOCAL
            ? { ...counted, environment: { ...counted.environment, revision: 7 } }
            : healths[params.environmentId as string]!,
        ),
      );
      const screen = await renderApp(pageOf(slug));

      for (const name of ["Runs par heure, 24 h", "Échecs par workflow, 24 h"]) {
        await expect.element(panelOf(screen, name).getByText(words)).toBeVisible();
      }
      expect(asked).toEqual([]);
    },
  );

  it("keeps the applications it checked when a check fails, without the counts", async () => {
    let fail = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", ({ params }) =>
        fail
          ? HttpResponse.json({ message: "down" }, { status: 500 })
          : HttpResponse.json(healths[params.environmentId as string]!),
      ),
    );
    const screen = await renderApp(pageOf("local"));
    await expect.element(panelOf(screen, "En ce moment")).toBeVisible();

    fail = true;
    await screen.queryClient.invalidateQueries();
    const applications = panelOf(screen, "Applications");
    await expect
      .element(applications.getByRole("cell", { name: "Non vérifiée" }).first())
      .toBeVisible();
    await expect
      .element(applications.getByRole("cell", { name: "http://localhost:3000" }))
      .toBeVisible();
    await expect.element(panelOf(screen, "En ce moment")).not.toBeInTheDocument();
  });

  it("says a check that never answered", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        HttpResponse.json({ message: "down" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(pageOf("local"));

    await expect
      .element(panelOf(screen, "Applications").getByRole("button", { name: "Réessayer" }))
      .toBeVisible();
    // Not checked is not « no API answers »: the runs are not read, and why.
    for (const title of ["Runs par heure, 24 h", "Échecs par workflow, 24 h"]) {
      await expect.element(panelOf(screen, title).getByText(`${unverified()}.`)).toBeVisible();
      expect(
        panelOf(screen, title)
          .getByText(/Aucune API ne répond/)
          .query(),
      ).toBeNull();
    }
  });

  it("says the check is on its way, not that no API answers, while it has not answered", async () => {
    const late = Promise.withResolvers<void>();
    // Answered once the test ends, not never (`delay("infinite")`): the worker stops at the end of
    // the file only when every request it holds has its response.
    onTestFinished(() => late.resolve());
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", async ({ params }) => {
        await late.promise;
        return HttpResponse.json(healths[params.environmentId as string]!);
      }),
    );
    const screen = await renderApp(pageOf("local"));

    const runs = panelOf(screen, "Runs par heure, 24 h");
    await expect.element(runs.getByText("Vérification de l'environnement…")).toBeVisible();
    expect(runs.getByText(/Aucune API ne répond/).query()).toBeNull();
  });

  it("has its place in the console of the sidebar, after the dashboard, current on its page", async () => {
    const screen = await renderApp(pageOf("local"));
    const sidebar = screen.getByRole("navigation", { name: "Navigation" });

    await expect
      .element(sidebar.getByRole("link", { name: "Monitoring" }))
      .toHaveAttribute("aria-current", "page");
    await expect
      .element(sidebar.getByRole("link", { name: "Monitoring" }))
      .toHaveAttribute("href", pageOf("local"));
    const names = sidebar
      .getByRole("link")
      .elements()
      .map((link) => link.textContent?.trim());
    expect(names.indexOf("Monitoring")).toBe(names.indexOf("Tableau de bord") + 1);
  });

  it("follows the environment chosen in the sidebar", async () => {
    const screen = await renderApp(pageOf("local"));
    const sidebar = screen.getByRole("navigation", { name: "Navigation" });

    await sidebar.getByRole("button", { name: "Local, environnement de la console" }).click();
    await screen.getByRole("menuitem", { name: "Production" }).click();

    await expect.element(screen.getByText(/^Les applications de Production, relues/)).toBeVisible();
    expect(screen.router.state.location.pathname).toBe(pageOf("production"));
  });

  it("opens the former address of the project on the environment of the sidebar", async () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ lastPlace: { project: "boutique", environment: "staging" } }),
    );
    const screen = await renderApp("/projects/boutique/monitoring", { keepPreferences: true });

    await expect.element(screen.getByText(/^Les applications de Staging, relues/)).toBeVisible();
    expect(screen.router.state.location.pathname).toBe(pageOf("staging"));
  });

  it("says an environment that does not exist", async () => {
    const screen = await renderApp(pageOf("nowhere"));

    await expect
      .element(screen.getByRole("heading", { name: "Environnement introuvable", level: 1 }))
      .toBeVisible();
  });

  it("says a project that does not exist at its former address", async () => {
    const screen = await renderApp("/projects/nowhere/monitoring");

    await expect
      .element(screen.getByRole("heading", { name: "Projet introuvable", level: 1 }))
      .toBeVisible();
  });
});

/** Local at revision 9: its API measures itself and keeps the end of its log. */
const measured: EnvironmentHealth = {
  ...counted,
  applications: [{ ...counted.applications[0]!, revision: 9 }],
  environment: { ...(counted.environment as typeof up), revision: 9 },
};

const MINUTE = 60_000;
const SINCE = "2026-11-10T11:30:00.000Z";
const MINUTES = Array.from({ length: 60 }, (_, index) =>
  new Date(Date.parse(SINCE) + index * MINUTE).toISOString(),
);
/** 60 minutes, `fill` but where `values` says. */
const minutes = <T,>(fill: T, values: Record<number, T> = {}) =>
  MINUTES.map((_, index) => values[index] ?? fill);
/** Nothing before the start of the API, 20 minutes ago, then from `first` to `last`. */
const sinceStart = (first: number, last: number) =>
  MINUTES.map((_, index) =>
    index < 40 ? null : Math.round((first + ((last - first) * (index - 40)) / 19) * 100) / 100,
  );

/**
 * The last hour of the API of Local, up for 20 minutes: `GET /orders/:id` asked 30 times with 2
 * refusals and 1 failure, `POST /orders` 4 times, and 3 requests to no route.
 */
const metrics: AdminMetrics = {
  instance: { id: "0198f0b2-aaaa-7000-8000-00000000beef" },
  now: "2026-11-10T12:30:00.000Z",
  startedAt: "2026-11-10T12:10:00.000Z",
  window: "1h",
  bucket: "1m",
  buckets: MINUTES,
  from: "2026-11-10T12:10:00.000Z",
  durationBounds: [5, 10, 25, 50, 75, 100, 250, 500, 750, 1000],
  process: {
    rss: sinceStart(170, 182),
    heapUsed: sinceStart(60, 64),
    cpu: sinceStart(0.02, 0.05),
    eventLoopP50: sinceStart(0.4, 0.5),
    eventLoopP99: sinceStart(3, 4.2),
    current: { rss: 182.4, heapUsed: 64.1, cpu: 0.051, eventLoopP50: 0.5, eventLoopP99: 4.2 },
  },
  routes: [
    {
      method: "GET",
      route: "/orders/:id",
      requests: minutes(0, { 45: 20, 59: 10 }),
      clientErrors: minutes(0, { 45: 2 }),
      serverErrors: minutes(0, { 59: 1 }),
      p95: minutes<number | null>(null, { 45: 40, 59: 90 }),
      durations: { p50: 12, p95: 85, p99: 240 },
    },
    {
      method: "POST",
      route: "/orders",
      requests: minutes(0, { 50: 4 }),
      clientErrors: minutes(0),
      serverErrors: minutes(0),
      p95: minutes<number | null>(null, { 50: 30 }),
      durations: { p50: 20, p95: 30, p99: null },
    },
  ],
  unmatched: minutes(0, { 52: 3 }),
};

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const RUN = "0198f0b2-7f1c-7a3e-9b2d-4c5e6f708192";
type LogLine = AdminLogs["lines"][number];
const lineOf = (
  seq: number,
  level: LogLine["level"],
  message: string,
  rest: Partial<LogLine> = {},
): LogLine => ({
  seq,
  time: `2026-11-10T12:2${seq}:00.000Z`,
  level,
  message,
  traceId: null,
  runId: null,
  text: JSON.stringify({ level, msg: message }),
  truncated: false,
  ...rest,
});

/** The end of the log of the API of Local, the oldest first as the API gives it. */
const logs: AdminLogs = {
  instance: metrics.instance,
  lines: [
    lineOf(1, "info", "Nest application successfully started"),
    lineOf(2, "info", "request completed", { traceId: TRACE }),
    lineOf(3, "error", "label printer unreachable", { traceId: TRACE, runId: RUN }),
  ],
  first: 1,
  last: 3,
  limits: { lines: 2000, bytes: 1_048_576, line: 8192 },
};

describe("what an API of the environment says of itself", () => {
  /** What the page asked of the measures and of the log of an API. */
  const read: URL[] = [];
  const listen = () => {
    read.length = 0;
    worker.use(
      getReadApplicationMetricsMockHandler(({ request }) => {
        const url = new URL(request.url);
        read.push(url);
        return { ...metrics, window: url.searchParams.get("window") === "24h" ? "24h" : "1h" };
      }),
      getReadApplicationLogsMockHandler(({ request }) => {
        const url = new URL(request.url);
        read.push(url);
        const traceId = url.searchParams.get("traceId");
        const runId = url.searchParams.get("runId");
        const level = url.searchParams.get("level");
        return {
          ...logs,
          lines: logs.lines.filter(
            (line) =>
              (traceId === null || line.traceId === traceId) &&
              (runId === null || line.runId === runId) &&
              (level !== "error" || line.level === "error"),
          ),
        };
      }),
    );
  };
  /** Local at revision 9, its measures and its log listened to. */
  const measuring = () => {
    listen();
    worker.use(
      getReadEnvironmentHealthMockHandler(({ params }) =>
        params.environmentId === LOCAL ? measured : healths[params.environmentId as string]!,
      ),
    );
  };
  const logsRead = () =>
    read.filter((url) => url.pathname.endsWith("/logs")).map((url) => url.searchParams);

  it("measures its process over the last hour, then over a day when asked", async () => {
    measuring();
    const screen = await renderApp(pageOf("local"));
    const performance = panelOf(screen, "Performances");

    await expect
      .element(
        performance.getByRole("img", {
          name: "Mémoire, maintenant : Totale (RSS) 182,4 Mo, Tas JavaScript 64,1 Mo.",
        }),
      )
      .toBeVisible();
    await expect
      .element(performance.getByRole("img", { name: "Processeur, maintenant : D'un cœur 5,1 %." }))
      .toBeVisible();
    await expect
      .element(
        performance.getByRole("img", {
          name: "Boucle d'événements, maintenant : Retard médian 0,5 ms, p99 4,2 ms.",
        }),
      )
      .toBeVisible();
    await expect.element(performance.getByText(/^Instance 0198f0b2…beef, démarrée/)).toBeVisible();
    const measures = () =>
      read
        .filter((url) => url.pathname.endsWith(`/applications/${MAIN_API}/metrics`))
        .map((url) => url.searchParams.get("window"));
    expect(measures()).toEqual(["1h"]);

    await performance.getByRole("button", { name: "24 h" }).click();
    await expect.poll(measures).toContain("24h");
  });

  it("measures and reads the API chosen when the environment deploys several", async () => {
    const BACK_OFFICE = "0198f0b2-0000-7000-8000-0000000000e4";
    listen();
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            applications: [
              ...boutique.applications,
              {
                ...project.applications[0]!,
                id: BACK_OFFICE,
                slug: "back-office",
                name: "Back-office",
              },
            ],
            environments: boutique.environments.map((environment) =>
              environment.id === LOCAL
                ? {
                    ...environment,
                    deployments: [
                      ...environment.deployments,
                      { applicationId: BACK_OFFICE, url: "http://localhost:3001", keySetAt: null },
                    ],
                  }
                : environment,
            ),
          },
        ],
      }),
      getReadEnvironmentHealthMockHandler(({ params }) =>
        params.environmentId === LOCAL
          ? {
              ...measured,
              applications: [
                ...measured.applications,
                { ...measured.applications[0]!, applicationId: BACK_OFFICE },
              ],
            }
          : healths[params.environmentId as string]!,
      ),
    );
    const screen = await renderApp(pageOf("local"));
    const asked = (what: "metrics" | "logs") =>
      read
        .filter((url) => url.pathname.endsWith(`/${what}`))
        .map((url) => url.pathname.split("/applications/")[1]!.split("/")[0]);
    // The first deployed, until another is chosen.
    await expect.poll(() => asked("metrics")).toEqual([MAIN_API]);

    await panelOf(screen, "Performances").getByLabelText("API").selectOptions("Back-office");

    await expect.poll(() => asked("metrics")).toEqual([MAIN_API, BACK_OFFICE]);
    await expect.poll(() => asked("logs").at(-1)).toBe(BACK_OFFICE);
  });

  it("lists its routes by their requests, with their errors and durations", async () => {
    measuring();
    const screen = await renderApp(pageOf("local"));
    const routes = panelOf(screen, "Routes");
    const table = routes.getByRole("table");

    await expect.element(table).toBeVisible();
    expect(cellsOf(table)).toEqual([
      ["GET /orders/:id", "30", "", "2", "1", "12 ms", "85 ms", "240 ms"],
      ["POST /orders", "4", "", "0", "0", "20 ms", "30 ms", "—"],
    ]);
    await expect
      .element(
        routes.getByRole("img", {
          name: "30 requêtes sur la dernière heure, au plus 20 en une minute",
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        routes.getByText("3 requêtes sur la dernière heure à une adresse qu'aucune route ne sert."),
      )
      .toBeVisible();
  });

  it("reads the end of its log, the newest first, each line opening on what it wrote", async () => {
    measuring();
    const screen = await renderApp(pageOf("local"));
    const journal = panelOf(screen, "Journaux");
    const table = journal.getByRole("table");

    await expect.element(table).toBeVisible();
    expect(cellsOf(table).map((cells) => cells.slice(1).join(" | ").split("\n")[0])).toEqual([
      "ERROR | label printer unreachable",
      "INFO | request completed",
      "INFO | Nest application successfully started",
    ]);
    await expect
      .element(journal.getByRole("link", { name: "Run 0198f0b2…8192" }))
      .toHaveAttribute("href", `/projects/boutique/environments/local/runs/${RUN}`);
    await journal.getByText("label printer unreachable", { exact: true }).click();
    await expect.element(journal.getByText(/"msg": "label printer unreachable"/)).toBeVisible();
    await expect
      .element(journal.getByText(/^3 lignes, les plus récentes\. L'API garde en mémoire/))
      .toBeVisible();
    expect(logsRead().map((search) => search.get("limit"))).toEqual(["200"]);
  });

  // Each line read « request completed », and had to be opened to know which (test of 2026-12-13).
  it("says beside a line of the access log its request, its status and its time", async () => {
    measuring();
    const access = {
      level: 30,
      req: { id: 7, method: "GET", url: "/orders" },
      res: { statusCode: 200 },
      responseTime: 4,
      msg: "request completed",
    };
    worker.use(
      getReadApplicationLogsMockHandler({
        ...logs,
        lines: [lineOf(4, "info", "request completed", { text: JSON.stringify(access) })],
      }),
    );
    const screen = await renderApp(pageOf("local"));
    const journal = panelOf(screen, "Journaux");
    await expect
      .element(journal.getByText("GET /orders · 200 · 4 ms", { exact: true }))
      .toBeVisible();
  });

  it("filters its log by level, by words and by request, as the API reads it", async () => {
    measuring();
    const screen = await renderApp(pageOf("local"));
    const journal = panelOf(screen, "Journaux");
    const level = journal.getByRole("combobox", { name: "Niveau" });
    const search = journal.getByRole("searchbox", { name: "Chercher dans les lignes" });

    await expect.element(journal.getByRole("table")).toBeVisible();
    await level.selectOptions("error et plus");
    await expect.poll(() => logsRead().at(-1)?.get("level")).toBe("error");
    await expect.element(journal.getByText("request completed")).not.toBeInTheDocument();

    await level.selectOptions("Tous");
    await search.fill("printer");
    await expect.poll(() => logsRead().at(-1)?.get("q")).toBe("printer");
    await search.fill("");
    await expect.poll(() => logsRead().at(-1)?.has("q")).toBe(false);

    await journal.getByRole("button", { name: "Requête 0af76519…319c" }).first().click();
    await expect.poll(() => logsRead().at(-1)?.get("traceId")).toBe(TRACE);
    await expect
      .element(journal.getByText("Nest application successfully started"))
      .not.toBeInTheDocument();
    await journal.getByRole("button", { name: "Retirer le filtre Requête 0af76519…319c" }).click();
    await expect.element(journal.getByText("Nest application successfully started")).toBeVisible();
  });

  it("filters its log by run, as the API reads it, until the filter is taken off", async () => {
    measuring();
    const screen = await renderApp(pageOf("local"));
    const journal = panelOf(screen, "Journaux");

    await journal
      .getByRole("button", { name: "Les lignes du run 0198f0b2…8192 seulement" })
      .click();
    await expect.poll(() => logsRead().at(-1)?.get("runId")).toBe(RUN);
    await expect
      .element(journal.getByText("Nest application successfully started"))
      .not.toBeInTheDocument();

    await journal.getByRole("button", { name: "Retirer le filtre Run 0198f0b2…8192" }).click();
    await expect.poll(() => logsRead().at(-1)?.has("runId")).toBe(false);
    await expect.element(journal.getByText("Nest application successfully started")).toBeVisible();
  });

  it("says an API before revision 9 gives neither, and asks it nothing", async () => {
    listen();
    const screen = await renderApp(pageOf("local"));

    await expect
      .element(
        panelOf(screen, "Performances").getByText(
          "API principale ne donne pas ses mesures : elle sert la révision 8 de l'API d'administration. Mettez à jour le code de l'outil, dans les réglages du projet, pour avoir la révision 9.",
        ),
      )
      .toBeVisible();
    await expect
      .element(panelOf(screen, "Journaux").getByText(/^API principale ne donne pas ses journaux/))
      .toBeVisible();
    await expect
      .element(panelOf(screen, "Performances").getByRole("group", { name: "Période des mesures" }))
      .not.toBeInTheDocument();
    expect(read).toEqual([]);
  });

  it("reads what an API that lists its features serves, and says what it does not (ADR 0032)", async () => {
    listen();
    worker.use(
      getReadEnvironmentHealthMockHandler(({ params }) =>
        params.environmentId === LOCAL
          ? {
              ...measured,
              applications: [
                {
                  ...measured.applications[0]!,
                  revision: 20,
                  features: ["meta", "meta.app", "metrics", "explicit"],
                },
              ],
            }
          : healths[params.environmentId as string]!,
      ),
    );
    const screen = await renderApp(pageOf("local"));

    await expect
      .element(
        panelOf(screen, "Performances").getByRole("img", {
          name: "Processeur, maintenant : D'un cœur 5,1 %.",
        }),
      )
      .toBeVisible();
    await expect
      .element(
        panelOf(screen, "Journaux").getByText(
          "API principale ne donne pas ses journaux : son API d'administration ne les sert pas.",
        ),
      )
      .toBeVisible();
    expect(logsRead()).toEqual([]);
  });

  it("says an API that does not answer, and an environment that deploys none", async () => {
    listen();
    const staging = await renderApp(pageOf("staging"));
    await expect
      .element(
        panelOf(staging, "Performances").getByText(
          "API principale ne répond pas : ses mesures ne se lisent pas.",
        ),
      )
      .toBeVisible();
    await expect
      .element(
        panelOf(staging, "Journaux").getByText(
          "API principale ne répond pas : ses journaux ne se lisent pas.",
        ),
      )
      .toBeVisible();
    await staging.unmount();

    const dev = await renderApp(pageOf("dev"));
    await expect
      .element(panelOf(dev, "Performances").getByText("Aucune API déployée : rien à mesurer."))
      .toBeVisible();
    await expect
      .element(panelOf(dev, "Journaux").getByText("Aucune API déployée : pas de journaux à lire."))
      .toBeVisible();
    expect(read).toEqual([]);
  });
});
