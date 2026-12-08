import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import {
  getListProjectsMockHandler,
  getReadEnvironmentHealthMockHandler,
} from "#src/api/generated/api.msw";
import type { Environment, EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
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
 * Boutique and its four environments: Local reads its API, Dev deploys nothing yet, Staging does
 * not answer, Production refuses the key of its API while its site answers.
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
    environment(LOCAL, "local", "Local", { color: "green", readByBrowser: false }),
    environment(DEV, "dev", "Dev", { color: "teal", deployments: [] }),
    environment(STAGING, "staging", "Staging", { color: "slate", protected: true }),
    environment(PRODUCTION, "production", "Production", { color: null, protected: true }),
  ],
};

const up = health.environment as Extract<EnvironmentHealth["environment"], { state: "up" }>;

const healths: Record<string, EnvironmentHealth> = {
  [LOCAL]: {
    ...health,
    environment: {
      ...up,
      revision: 3,
      runs: { pending: 1, running: 2, sleeping: 3, waiting: 4, failed: 9 },
      recent: { hours: 24, runs: 30, failed: 3 },
      overdue: { runs: 2, oldest: "2026-11-10T08:00:00.000Z", workflows: [] },
    },
  },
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

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentHealthMockHandler(({ params }) => healths[params.environmentId as string]!),
);

const page = "/projects/boutique/monitoring";

/** The card of an environment, by its name. */
const cardOf = (screen: Awaited<ReturnType<typeof renderApp>>, name: string) =>
  screen.getByRole("main").getByRole("region", { name, exact: true });

/** The search of the address a link leads to. */
const searchOf = (link: { element(): Element }) =>
  new URL(link.element().getAttribute("href")!, location.origin).searchParams;

describe("the monitoring of a project", () => {
  it("puts each environment in a card: its applications that answer, then what its runs did", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await expect.element(main.getByRole("heading", { name: "Monitoring", level: 1 })).toBeVisible();
    for (const name of ["Local", "Dev", "Staging", "Production"]) {
      await expect.element(main.getByRole("heading", { name, level: 3 })).toBeVisible();
    }
    const card = cardOf(screen, "Local");
    await expect.element(card.getByText("1 sur 1 répond")).toBeVisible();
    const started = card.getByRole("link", { name: /^Runs, 24 h/ });
    await expect.element(started).toMatchTextContent(/30$/);
    await expect
      .element(started)
      .toHaveAttribute("href", "/projects/boutique/environments/local/runs?since=24h");
    const failed = card.getByRole("link", { name: /^Échecs, 24 h/ });
    await expect.element(failed).toMatchTextContent(/3$/);
    expect(searchOf(failed).get("status")).toBe("failed");
    const unfinished = card.getByRole("link", { name: /^Pas finis/ });
    await expect.element(unfinished).toMatchTextContent(/10$/);
    expect(searchOf(unfinished).get("status")).toBe("pending,running,sleeping,waiting");
    const late = card.getByRole("link", { name: /^En retard/ });
    await expect.element(late).toMatchTextContent(/2$/);
    await expect
      .element(late)
      .toHaveAttribute("href", "/projects/boutique/environments/local/workflows?show=late");
    await expect
      .element(card.getByRole("link", { name: "Tableau de bord de Local" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local");
  });

  it("leads nowhere from a figure at zero", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(() => ({
        ...healths[LOCAL]!,
        environment: { ...up, revision: 3, runs: {}, recent: { hours: 24, runs: 0, failed: 0 } },
      })),
    );
    const screen = await renderApp(page);
    const card = cardOf(screen, "Local");

    await expect.element(card.getByText("Runs, 24 h")).toBeVisible();
    await expect.element(card.getByRole("link", { name: /^Runs, 24 h/ })).not.toBeInTheDocument();
    await expect.element(card.getByRole("link", { name: /^Pas finis/ })).not.toBeInTheDocument();
  });

  it("opens all the runs of a project before revision 3, which filters on one status alone", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(() => ({
        ...healths[LOCAL]!,
        environment: { ...(healths[LOCAL]!.environment as typeof up), revision: 2 },
      })),
    );
    const screen = await renderApp(page);
    const card = cardOf(screen, "Local");

    await expect
      .element(card.getByRole("link", { name: /^Runs, 24 h/ }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/runs");
    await expect
      .element(card.getByRole("link", { name: /^Pas finis/ }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/runs");
    expect(searchOf(card.getByRole("link", { name: /^Échecs, 24 h/ })).get("status")).toBe(
      "failed",
    );
  });

  it("says an environment that deploys nothing, and counts no run there", async () => {
    const screen = await renderApp(page);
    const card = cardOf(screen, "Dev");

    await expect.element(card.getByText("Aucune application déployée")).toBeVisible();
    await expect
      .element(card.getByText("Aucune API déployée : pas de runs à compter."))
      .toBeVisible();
  });

  it("tells an environment that does not answer, with dashes for what cannot be read", async () => {
    const screen = await renderApp(page);
    const card = cardOf(screen, "Staging");

    await expect.element(card.getByText("Injoignable")).toBeVisible();
    await expect.element(card.getByText("—").first()).toBeVisible();
    expect(card.getByText("—").elements()).toHaveLength(4);
    await expect.element(card.getByRole("link", { name: /^Runs/ })).not.toBeInTheDocument();
  });

  it("tells which application does not answer when another does, and why", async () => {
    const screen = await renderApp(page);
    const card = cardOf(screen, "Production");

    await expect.element(card.getByText("1 sur 2 répond")).toBeVisible();
    await expect.element(card.getByText("API principale : clé refusée")).toBeVisible();
    await expect.element(card.getByText("prod", { exact: true })).toBeVisible();
  });

  it("says when the tool could not check an environment, without the figures it had", async () => {
    let fail = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", ({ params }) =>
        fail && params.environmentId === LOCAL
          ? HttpResponse.json({ message: "down" }, { status: 500 })
          : HttpResponse.json(healths[params.environmentId as string]!),
      ),
    );
    const screen = await renderApp(page);
    const card = cardOf(screen, "Local");
    await expect.element(card.getByRole("link", { name: /^Runs, 24 h/ })).toBeVisible();

    fail = true;
    await screen.queryClient.invalidateQueries();
    await expect.element(card.getByText("Non vérifié")).toBeVisible();
    await expect.element(card.getByRole("link", { name: /^Runs, 24 h/ })).not.toBeInTheDocument();
  });

  it("has its place in the sidebar, under the view of the project, current on its page", async () => {
    const screen = await renderApp(page);
    const sidebar = screen.getByRole("navigation", { name: "Navigation" });

    await expect
      .element(sidebar.getByRole("link", { name: "Monitoring" }))
      .toHaveAttribute("aria-current", "page");
    const names = sidebar
      .getByRole("link")
      .elements()
      .map((link) => link.textContent?.trim());
    expect(names.indexOf("Monitoring")).toBe(names.indexOf("Vue du projet") + 1);
    await expect
      .element(sidebar.getByRole("link", { name: "Vue du projet" }))
      .not.toHaveAttribute("aria-current");
  });

  it("says a project that does not exist", async () => {
    const screen = await renderApp("/projects/nowhere/monitoring");

    await expect
      .element(screen.getByRole("heading", { name: "Projet introuvable", level: 1 }))
      .toBeVisible();
  });
});
