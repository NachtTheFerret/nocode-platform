import "./styles.css";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { page as browser } from "vitest/browser";

import { getListProjectsQueryKey } from "#src/api/generated/api";
import {
  getListProjectsMockHandler,
  getReadApplicationsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { health, LOCAL, MAIN_API, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const SITE = "0198f0b2-0000-7000-8000-0000000000d1";

/** Boutique, its API in Local and Production, its site in Local only. */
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

  // The tool gives the addresses of Dev: there is none to add (test of 2026-12-16, N3).
  it("says why an application has no address in Dev, and offers to add none (N3)", async () => {
    const [local, production] = boutique.environments;
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            environments: [
              { ...local!, name: "Dev", slug: "dev", deployedByTool: true, deployments: [] },
              production!,
            ],
          },
        ],
      }),
    );
    const why = "Elle y tourne une fois son code déployé depuis la branche de Dev.";
    const screen = await renderApp(page);

    await expect.element(cellOf(screen, 1, 0).getByText(why)).toBeVisible();
    await expect
      .element(cellOf(screen, 2, 0).getByText("L'outil ne déploie pas encore les sites."))
      .toBeVisible();
    expect(cellOf(screen, 1, 0).getByRole("link").elements()).toEqual([]);

    const itsPage = await renderApp("/projects/boutique/environments/dev/apps/api");
    await expect.element(itsPage.getByRole("main").last().getByText(why)).toBeVisible();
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

  it("says an environment it could not check, not that none of its applications answers", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", ({ params }) =>
        params.environmentId === LOCAL
          ? HttpResponse.json(healthOf(LOCAL))
          : HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(page);
    const head = screen.getByRole("main").getByRole("columnheader").nth(2);

    await expect.element(head.getByText("Non vérifié")).toBeVisible();
    expect(head.getByText(/Aucune application ne répond/).elements()).toEqual([]);
  });

  it("lists the applications of the repository, with their folder, what each API serves and its port", async () => {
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
    const declared = screen.getByRole("region", { name: "Applications du dépôt" });
    const api = declared.getByRole("row").nth(1);

    await expect.element(api.getByText("apps/api")).toBeVisible();
    await expect.element(api.getByText("la racine et orders")).toBeVisible();
    await expect.element(api.getByText("3000")).toBeVisible();
    await expect
      .element(declared.getByRole("link", { name: "Modifier les applications" }))
      .toHaveAttribute("href", "/projects/boutique/settings#applications");
    await expect
      .element(declared.getByText(/^Ce projet n'a pas encore de dépôt : ses applications/))
      .toBeVisible();
  });

  it("says the branch the applications are read in, and one whose folder is gone", async () => {
    const applications = boutique.applications.map((application) =>
      application.id === SITE
        ? { ...application, missingSince: "2026-12-07T10:00:00.000Z" }
        : application,
    );
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, applications }] }),
      getReadApplicationsMockHandler({
        branch: "main",
        devBranch: null,
        problem: null,
        changed: false,
        applications,
        kinds: {},
        unrecognised: [],
      }),
    );
    const screen = await renderApp(page);
    const declared = screen.getByRole("region", { name: "Applications du dépôt" });

    await expect
      .element(declared.getByText("Lues dans les dossiers apps/* de la branche main du dépôt."))
      .toBeVisible();
    await expect
      .element(declared.getByRole("row").nth(2).getByText("Pas de dossier dans le dépôt"))
      .toBeVisible();
    expect(declared.getByRole("row").nth(1).getByText("Pas de dossier").elements()).toEqual([]);
  });

  // Its folder is there, without its package.json (test of 2026-12-16).
  it("says why the folder of an application is no longer one", async () => {
    const applications = boutique.applications.map((application, index) =>
      index === 1 ? { ...application, missingSince: "2026-12-07T10:00:00.000Z" } : application,
    );
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, applications }] }),
      getReadApplicationsMockHandler({
        branch: "main",
        devBranch: null,
        problem: null,
        changed: false,
        applications,
        kinds: {},
        unrecognised: [{ folder: applications[1]!.slug, reason: "no_package" }],
      }),
    );
    const screen = await renderApp(page);
    const declared = screen.getByRole("region", { name: "Applications du dépôt" });
    await expect
      .element(
        declared.getByRole("row").nth(2).getByText("Dossier non reconnu : pas de package.json"),
      )
      .toBeVisible();
  });

  it("says an application to come, in the view and in the sidebar", async () => {
    const billing = {
      id: "0198f0b2-0000-7000-8000-0000000000d1",
      slug: "billing",
      name: "Facturation",
      type: "api" as const,
      group: null,
      missingSince: "2026-12-08T10:00:00.000Z",
      upcoming: true,
    };
    const applications = [...boutique.applications, billing];
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, applications }] }),
      getReadApplicationsMockHandler({
        branch: "main",
        devBranch: null,
        problem: null,
        changed: false,
        applications,
        kinds: {},
        unrecognised: [],
      }),
    );
    const screen = await renderApp(page);
    const row = screen
      .getByRole("region", { name: "Applications du dépôt" })
      .getByRole("row")
      .filter({ hasText: "apps/billing" });

    await expect
      .element(row.getByText("À venir : son code attend un commit ou une fusion"))
      .toBeVisible();
    // Not a folder gone: one still to come.
    expect(row.getByText("Pas de dossier dans le dépôt").elements()).toEqual([]);

    const local = await renderApp("/projects/boutique/environments/local");
    const link = local
      .getByRole("list", { name: "Applications dans Local" })
      .getByRole("link", { name: /^Facturation/ });
    await expect
      .element(link)
      .toHaveAttribute("title", "Facturation · À venir : son code attend un commit ou une fusion");
    await expect.element(link.getByText("À venir", { exact: true })).toBeVisible();
  });

  // Removed, its folder deleted and committed, it stayed greyed out in the menu (#460).
  it("leaves out of the sidebar an application whose folder is gone, kept in the settings", async () => {
    const applications = boutique.applications.map((application) =>
      application.id === SITE
        ? { ...application, missingSince: "2026-12-07T10:00:00.000Z" }
        : application,
    );
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, applications }] }),
      getReadApplicationsMockHandler({
        branch: "main",
        devBranch: null,
        problem: null,
        changed: false,
        applications,
        kinds: {},
        unrecognised: [],
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/local");
    const menu = screen.getByRole("list", { name: "Applications dans Local" });
    await expect.element(menu.getByRole("link", { name: /^API principale/ })).toBeVisible();
    expect(menu.getByRole("link", { name: /^Site/ }).elements()).toEqual([]);

    const settings = await renderApp(page);
    await expect
      .element(
        settings
          .getByRole("region", { name: "Applications du dépôt" })
          .getByRole("row")
          .filter({ hasText: "apps/site" }),
      )
      .toBeVisible();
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
          .getByRole("region", { name: "Applications du dépôt" })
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

  it("scrolls the table sideways past a few environments, the applications kept at the left", async () => {
    const more = Array.from({ length: 8 }, (_, index) => ({
      ...boutique.environments[1]!,
      id: `0198f0b2-0000-7000-8000-0000000001${String(index).padStart(2, "0")}`,
      slug: `staging-${index + 1}`,
      name: `Staging ${index + 1}`,
    }));
    worker.use(
      getListProjectsMockHandler({
        projects: [{ ...boutique, environments: [...boutique.environments, ...more] }],
      }),
    );
    const screen = await renderApp(page);
    const table = screen
      .getByRole("region", { name: "Applications et environnements" })
      .getByRole("table");
    await expect.element(table.getByRole("columnheader", { name: /Staging 8/ })).toBeVisible();
    const scroller = table.element().parentElement!;

    // Each environment keeps a column of 16 rem: the table scrolls rather than squeezing them.
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    for (const header of table.getByRole("columnheader").elements().slice(1)) {
      expect(header.getBoundingClientRect().width).toBeGreaterThanOrEqual(16 * rem);
    }
    const application = table.getByRole("rowheader", { name: /^API principale/ }).element();
    const left = application.getBoundingClientRect().left;
    scroller.scrollLeft = 600;
    await expect.poll(() => scroller.scrollLeft).toBe(600);
    expect(application.getBoundingClientRect().left).toBe(left);
  });

  it("draws the bottom of the table once, by its frame", async () => {
    const screen = await renderApp(page);
    const table = screen
      .getByRole("region", { name: "Applications et environnements" })
      .getByRole("table");
    await expect.element(table.getByRole("rowheader", { name: /^Site/ })).toBeVisible();
    const frame = getComputedStyle(table.element().parentElement!);
    expect(frame.borderBottomWidth).toBe("1px");

    const last = table.getByRole("row").last();
    for (const cell of [
      ...last.getByRole("rowheader").elements(),
      ...last.getByRole("cell").elements(),
    ]) {
      expect(getComputedStyle(cell).borderBottomWidth).toBe("0px");
    }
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

  it("offers no new environment: the project came with its four", async () => {
    const screen = await renderApp(page);

    const main = screen.getByRole("main");
    await expect.element(main.getByRole("link", { name: "Réglages du projet" })).toBeVisible();
    expect(main.getByRole("link", { name: "Nouvel environnement" }).elements()).toEqual([]);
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
