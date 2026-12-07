import "./styles.css";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { page as browser } from "vitest/browser";

import { getListProjectsQueryKey } from "#src/api/generated/api";
import {
  getListEnvironmentRunsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { health, LOCAL, MAIN_API, project, runs } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const SITE = "0198f0b2-0000-7000-8000-0000000000d1";

/** Boutique, its API in Local and Production, its site in Local only. */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    { id: SITE, slug: "site", name: "Site", type: "web", group: null, missingSince: null },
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

/** Local answers, its site too; Production refuses the key of its API. */
const healthOf = (environmentId: string): EnvironmentHealth =>
  environmentId === LOCAL
    ? {
        ...health,
        applications: [
          ...health.applications,
          {
            applicationId: SITE,
            state: "up",
            self: null,
            revision: null,
            http: { status: 200 },
            figures: null,
          },
        ],
      }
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
      };

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentHealthMockHandler(({ params }) => healthOf(params.environmentId as string)),
  getListEnvironmentRunsMockHandler(runs),
);

const page = `/projects/boutique`;

/** The cell of an application in an environment, in the table of the page. */
const cellOf = (screen: Awaited<ReturnType<typeof renderApp>>, row: number, column: number) =>
  screen
    .getByRole("main")
    .getByRole("table")
    .first()
    .getByRole("row")
    .nth(row)
    .getByRole("cell")
    .nth(column);

describe("the view of a project", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it("says what it holds, then each application in each environment: its state, its address, what it did", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await expect.element(main.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await expect
      .element(
        main.getByText("2 applications · 2 environnements · une base de données par environnement"),
      )
      .toBeVisible();
    const api = cellOf(screen, 1, 0);
    await expect.element(api.getByRole("link", { name: /^Répond :/ })).toBeVisible();
    await expect.element(api.getByText("http://localhost:3000")).toBeVisible();
    await expect.element(api.getByText(/^2 échecs en 24 h, dernier/)).toBeVisible();
    await expect.element(cellOf(screen, 2, 0).getByText("HTTP 200")).toBeVisible();
  });

  it("tells a refused key, and leads to where it is replaced", async () => {
    const screen = await renderApp(page);
    const cell = cellOf(screen, 1, 1);

    await expect.element(cell.getByRole("link", { name: /^Clé refusée :/ })).toBeVisible();
    await expect
      .element(
        cell.getByRole("link", { name: "Remplacer la clé d'API principale dans Production" }),
      )
      .toHaveAttribute("href", "/projects/boutique/environments/production/settings#api");
  });

  it("tells an application an environment does not deploy, and leads to where it is added", async () => {
    const screen = await renderApp(page);
    const cell = cellOf(screen, 2, 1);

    await expect.element(cell.getByText("Non déployée")).toBeVisible();
    await expect
      .element(cell.getByRole("link", { name: "Ajouter l'adresse de Site dans Production" }))
      .toHaveAttribute("href", "/projects/boutique/environments/production/settings#site");
  });

  it("heads each environment with how it does, its failures, its dashboard and its settings", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    const head = main.getByRole("columnheader").nth(2);

    await expect.element(head.getByText("Aucune application ne répond")).toBeVisible();
    await expect.element(main.getByRole("columnheader").nth(1).getByText("Répond")).toBeVisible();
    await expect
      .element(main.getByRole("link", { name: "Tableau de bord de Local" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local");
    await main.getByRole("link", { name: "Réglages de Production" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/production/settings");
  });

  it("lists the last failures of each environment apart, and says one it cannot read", async () => {
    const asked: string[] = [];
    worker.use(
      getListEnvironmentRunsMockHandler(({ params, request }) => {
        const search = new URL(request.url).searchParams;
        asked.push(
          `${params.environmentId as string} ${search.get("status")} ${search.get("limit")}`,
        );
        return runs;
      }),
    );
    const screen = await renderApp(page);
    const failures = screen.getByRole("region", { name: "Derniers échecs" });

    await expect.element(failures.getByRole("link", { name: /fulfill-order/ })).toBeVisible();
    await expect
      .element(failures.getByText("Production n'a pas pu être lu : aucune application ne répond."))
      .toBeVisible();
    // Only the environment that answers is read, its last five failures.
    expect(new Set(asked)).toEqual(new Set([`${LOCAL} failed 5`]));
  });

  it("keeps the last failures of an environment when they cannot be read again, and says so", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(runs),
      ),
    );
    const screen = await renderApp(page);
    const failures = screen.getByRole("region", { name: "Derniers échecs" });
    await expect.element(failures.getByRole("link", { name: /fulfill-order/ })).toBeVisible();

    down = true;
    // Back to the tab: the failures are read again.
    focusManager.setFocused(true);

    await expect
      .element(failures.getByText(/^Les échecs n'ont pas pu être relus : ils sont montrés/))
      .toBeVisible();
    await expect.element(failures.getByRole("link", { name: /fulfill-order/ })).toBeVisible();
  });

  it("says an environment it could not check, not that none of its applications answers", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", ({ params }) =>
        params.environmentId === LOCAL
          ? HttpResponse.json(healthOf(LOCAL))
          : HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(page);
    const failures = screen.getByRole("region", { name: "Derniers échecs" });

    await expect
      .element(failures.getByText("L'outil n'a pas pu vérifier cet environnement."))
      .toBeVisible();
    expect(failures.getByText(/aucune application ne répond/).elements()).toEqual([]);
  });

  it("lists the applications as declared, with what each API serves and its port", async () => {
    worker.use(
      getReadEnvironmentPlanMockHandler(({ params }) => ({
        applications:
          params.environmentId === LOCAL
            ? [
                {
                  applicationId: MAIN_API,
                  source: "live",
                  readAt: "2026-11-12T09:00:00.000Z",
                  plan: {
                    id: "api",
                    port: 3000,
                    serves: { root: true, modules: ["orders"] },
                    workflows: [],
                    events: [],
                  },
                },
              ]
            : [],
      })),
    );
    const screen = await renderApp(page);
    const declared = screen.getByRole("region", { name: "Applications déclarées" });
    const api = declared.getByRole("row").nth(1);

    await expect.element(api.getByText("la racine et orders")).toBeVisible();
    await expect.element(api.getByText("3000")).toBeVisible();
    await expect
      .element(declared.getByRole("link", { name: "Modifier les applications" }))
      .toHaveAttribute("href", "/projects/boutique/settings#applications");
  });

  it("files the applications of a group under its name, in the view and in the sidebar", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            applications: boutique.applications.map((application) =>
              application.id === SITE ? { ...application, group: "Vitrine" } : application,
            ),
          },
        ],
      }),
    );
    const screen = await renderApp(page);
    const matrix = screen.getByRole("region", { name: "Applications et environnements" });

    await expect.element(matrix.getByText("Vitrine", { exact: true }).first()).toBeVisible();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Applications déclarées" })
          .getByRole("cell", { name: "Vitrine" }),
      )
      .toBeVisible();

    const local = await renderApp("/projects/boutique/environments/local");
    await expect
      .element(
        local
          .getByRole("list", { name: "Vitrine dans Local" })
          .getByRole("link", { name: /^Site/ }),
      )
      .toBeVisible();
    await expect
      .element(
        local
          .getByRole("list", { name: "Applications dans Local" })
          .getByRole("link", { name: /^API principale/ }),
      )
      .toBeVisible();
  });

  it("shows a card per application on a phone, a line per environment", async () => {
    await browser.viewport(390, 844);
    onTestFinished(() => browser.viewport(1280, 800));
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await expect
      .element(
        main
          .getByRole("listitem")
          .filter({ hasText: /^API principale/ })
          .first(),
      )
      .toBeVisible();
    // The table of the matrix, the first of the page, is not drawn.
    expect(main.element().querySelector("table")?.checkVisibility()).toBe(false);
  });

  it("leads to a new environment", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("link", { name: "Nouvel environnement" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/new");
  });

  it("asks for a first environment on its own page", async () => {
    worker.use(getListProjectsMockHandler({ projects: [{ ...boutique, environments: [] }] }));
    const screen = await renderApp(page);

    await screen.getByRole("link", { name: "Ajoutez celui où il tourne" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/new");
  });

  it("keeps the page when the projects fail to load again, and says so", async () => {
    let down = false;
    worker.use(
      http.get("*/projects", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json({ projects: [boutique] }),
      ),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await expect
      .element(cellOf(screen, 1, 0).getByRole("link", { name: /^Répond :/ }))
      .toBeVisible();

    down = true;
    // Back to the tab: what is shown is read again.
    focusManager.setFocused(true);

    await expect
      .poll(() => screen.queryClient.getQueryState(getListProjectsQueryKey())?.status)
      .toBe("error");
    await expect
      .element(cellOf(screen, 1, 0).getByRole("link", { name: /^Répond :/ }))
      .toBeVisible();
    // The re-read that failed is said, for a reason of the tool, not of an environment.
    const notice = main.getByText(/Le projet n'a pas pu être relu/);
    await expect.element(notice).toBeVisible();
    expect(notice.element().closest('[role="status"]')?.textContent).toBe(
      "Le projet n'a pas pu être relu : il est montré tel qu'il était. Le serveur de l'outil a renvoyé une erreur, ou n'a pas répondu.",
    );
  });

  it("says a project that does not exist", async () => {
    const screen = await renderApp(`/projects/${LOCAL}`);

    await expect.element(screen.getByRole("heading", { name: "Projet introuvable" })).toBeVisible();
  });
});
