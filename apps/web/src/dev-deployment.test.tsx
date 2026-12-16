import "./styles.css";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import {
  getDeployDevMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListJobsMockHandler,
  getListProjectsMockHandler,
  getReadDevMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { DevState, EnvironmentHealth, Job, Project } from "#src/api/generated/api.schemas";
import { engine, health, MAIN_API, project, runs, workflows } from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

const DEV = "0198f0b2-0000-7000-8000-0000000000d1";

/** Boutique with Dev, which the tool deploys. */
const boutique: Project = {
  ...project,
  environments: [
    ...project.environments,
    {
      id: DEV,
      slug: "dev",
      name: "Dev",
      icon: null,
      color: null,
      branch: null,
      protected: false,
      deployedByTool: true,
      readByBrowser: false,
      createdAt: "2026-11-15T10:00:00.000Z",
      deployments: [{ applicationId: MAIN_API, url: "http://127.0.0.1:4100", keySetAt: null }],
    },
  ],
};

const step = (name: Job["steps"][number]["name"], status: Job["steps"][number]["status"]) => ({
  name,
  status,
  startedAt: null,
  endedAt: null,
  exitCode: status === "failed" ? 1 : null,
  output: status === "failed" ? "api:build: error TS2304: Cannot find name 'orders'." : "",
});

const deploy = (status: Job["status"], steps: Job["steps"]): Job => ({
  id: "0198f0b2-0000-7000-8000-0000000000d2",
  kind: "dev",
  branch: "dev",
  commit: "b".repeat(40),
  status,
  createdAt: "2026-11-15T10:00:00.000Z",
  startedAt: "2026-11-15T10:00:00.000Z",
  endedAt: status === "running" ? null : "2026-11-15T10:01:00.000Z",
  steps,
});

/** Dev runs a, its branch went to b, whose build failed; its API restarted twice. */
const failed: DevState = {
  branch: "dev",
  head: "b".repeat(40),
  commit: "a".repeat(40),
  deployedAt: "2026-11-15T09:00:00.000Z",
  job: deploy("failed", [
    step("checkout", "passed"),
    step("install", "passed"),
    step("build", "failed"),
    step("database", "skipped"),
    step("start", "skipped"),
  ]),
  applications: [
    {
      applicationId: MAIN_API,
      name: "API principale",
      slug: "api",
      status: "running",
      restarts: 2,
      startedAt: "2026-11-15T09:00:00.000Z",
      // Long enough to scroll: its last line at the bottom.
      output: `${'{"level":30,"msg":"Mapped a route"}\n'.repeat(200)}{"level":30,"msg":"Nest application successfully started"}\n`,
    },
  ],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentHealthMockHandler(health),
  getReadEnvironmentEngineMockHandler(engine),
  getReadEnvironmentPlanMockHandler(),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  getReadDevMockHandler(failed),
  getListJobsMockHandler({ jobs: [] }),
);

const page = "/projects/boutique/environments/dev";

describe("the code Dev runs", () => {
  // Only the editor said that a migration can be taken out (test of 2026-12-16).
  it("leads to the migration that failed, in the editor", async () => {
    worker.use(
      getReadDevMockHandler({
        ...failed,
        job: deploy("failed", [
          step("checkout", "passed"),
          step("install", "passed"),
          step("build", "passed"),
          step("database", "failed"),
          step("start", "skipped"),
        ]),
      }),
    );
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Code déployé" });
    const link = card.getByRole("link", { name: "la migration" });
    await expect.element(link).toBeVisible();
    expect(link.element().getAttribute("href")).toMatch(
      /^\/projects\/boutique\/editor\?.*migration=true/,
    );
  });

  it("says that an application was stopped for the memory it took (L9)", async () => {
    const [application] = failed.applications;
    worker.use(
      getReadDevMockHandler({
        ...failed,
        applications: [{ ...application!, stoppedFor: "memory" }],
      }),
    );
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Code déployé" });
    await expect
      .element(card.getByText("· arrêtée la dernière fois pour avoir pris plus de 1 Go de mémoire"))
      .toBeVisible();
  });

  it("says the commit Dev runs, a branch that went further, and a deploy that failed with its steps", async () => {
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Code déployé" });

    await expect.element(card.getByText("aaaaaaa")).toBeVisible();
    await expect.element(card.getByText("bbbbbbb")).toBeVisible();
    await expect.element(card.getByText(/n'est pas encore déployé/)).toBeVisible();
    await expect
      .element(
        card.getByText(
          "Dernier déploiement en échec : construction. Dev fait tourner le code d'avant.",
        ),
      )
      .toBeVisible();
    await expect.element(card.getByText("relancée 2 fois", { exact: false })).toBeVisible();

    await card.getByRole("button", { name: "Voir le détail" }).click();
    const dialog = screen.getByRole("dialog", { name: "Déploiement de dev" });
    await expect
      .element(dialog.getByText("Cannot find name 'orders'", { exact: false }))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Fermer" }).click();

    await card.getByRole("button", { name: "Journaux de API principale" }).click();
    const logs = screen.getByRole("dialog", { name: "Journaux de API principale" });
    await expect
      .element(logs.getByText("Nest application successfully started", { exact: false }))
      .toBeVisible();
    // Opened on its last lines.
    const pre = logs.getByText("Nest application successfully started", { exact: false }).element();
    expect(pre.scrollTop + pre.clientHeight).toBeGreaterThanOrEqual(pre.scrollHeight - 1);
  });

  // Dev ran a commit whose checks had failed, under « Dernier déploiement réussi » (test of
  // 2026-12-13, J35).
  it("says when the commit Dev runs failed its checks, and at which step (J35)", async () => {
    const checks = (commit: string, status: Job["status"], drafts?: Job["drafts"]): Job => ({
      ...deploy(status, [
        step("checkout", "passed"),
        step("install", "passed"),
        step("checks", status === "failed" ? "failed" : "passed"),
      ]),
      kind: "checks",
      commit,
      ...(drafts ? { drafts } : {}),
    });
    const jobs: Job[] = [
      // The checks of the commit with drafts are not those of the code Dev runs.
      checks("a".repeat(40), "passed", { count: 1, savedAt: "2026-11-15T10:00:00.000Z" }),
      checks("a".repeat(40), "failed"),
      checks("9".repeat(40), "passed"),
    ];
    worker.use(
      getReadDevMockHandler({
        ...failed,
        head: "a".repeat(40),
        job: { ...deploy("passed", [step("checkout", "passed")]), commit: "a".repeat(40) },
      }),
      getListJobsMockHandler(() => ({ jobs })),
    );
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Code déployé" });

    await expect.element(card.getByText(/^Dernier déploiement réussi/)).toBeVisible();
    await expect
      .element(
        card.getByText(
          "Le commit aaaaaaa que Dev fait tourner a échoué à ses vérifications : vérifications (types, lint).",
        ),
      )
      .toBeVisible();
  });

  it("deploys again when asked, and says the deploy under way", async () => {
    let state = failed;
    const asked: unknown[] = [];
    worker.use(
      getReadDevMockHandler(() => state),
      getDeployDevMockHandler(async ({ request }) => {
        asked.push(await request.json());
        state = {
          ...failed,
          job: deploy("running", [
            step("checkout", "passed"),
            step("install", "running"),
            step("build", "pending"),
            step("database", "pending"),
            step("start", "pending"),
          ]),
        };
        return state.job!;
      }),
    );
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Code déployé" });
    await card.getByRole("button", { name: "Redéployer" }).click();

    await expect
      .element(card.getByRole("status"))
      .toHaveTextContent("Déploiement en cours : installation (pnpm install)");
    // Never past what may hold it: nothing here says that it is held (test of 2026-12-16, N5).
    expect(asked).toEqual([{ anyway: false }]);
    // Not twice at once.
    await expect.element(card.getByRole("button", { name: "Redéployer" })).toBeDisabled();
  });

  // A column renamed, its migration waiting for an answer: the code went to Dev all the same, and
  // every route of the table answered 500 under « Dernier déploiement réussi » (test of
  // 2026-12-15, L2 and L4).
  it("says a deploy held for want of its migration, where to write it, and deploys it all the same", async () => {
    const skipped = (["checkout", "install", "build", "database", "migrate", "start"] as const).map(
      (name) => step(name, "skipped"),
    );
    let state: DevState = { ...failed, job: { ...deploy("failed", skipped), held: "migration" } };
    const asked: unknown[] = [];
    worker.use(
      getReadDevMockHandler(() => state),
      getDeployDevMockHandler(async ({ request }) => {
        asked.push(await request.json());
        state = { ...failed, job: deploy("running", [step("checkout", "running")]) };
        return state.job!;
      }),
    );
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Code déployé" });

    await expect
      .element(card.getByText(/^Déploiement retenu .* : la migration de la base n'a pas pu/))
      .toMatchTextContent(/Dev fait tourner le code d'avant ;/);
    await expect
      .element(card.getByRole("link", { name: "Voir la migration dans l'éditeur" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=dev&migration=true");
    expect(card.getByText(/Dernier déploiement/).query()).toBeNull();
    // No step ran: there is no detail to show.
    expect(card.getByRole("button", { name: "Voir le détail" }).query()).toBeNull();

    await card.getByRole("button", { name: "Déployer quand même" }).click();

    await expect.element(card.getByRole("status")).toMatchTextContent(/^Déploiement en cours/);
    expect(asked).toEqual([{ anyway: true }]);
    await expect.element(card.getByRole("button", { name: "Redéployer" })).toBeDisabled();
  });

  it("keeps the logs where the reader scrolled while a deploy runs and Dev is read again", async () => {
    const clock = pollingClock();
    const lines = `${'{"level":30,"msg":"Mapped a route"}\n'.repeat(200)}`;
    let state: DevState = {
      ...failed,
      job: deploy("running", [
        step("checkout", "passed"),
        step("install", "running"),
        step("build", "pending"),
        step("database", "pending"),
        step("start", "pending"),
      ]),
      applications: [{ ...failed.applications[0]!, output: `${lines}First start\n` }],
    };
    worker.use(getReadDevMockHandler(() => state));
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Code déployé" });
    await card.getByRole("button", { name: "Journaux de API principale" }).click();
    const logs = screen.getByRole("dialog", { name: "Journaux de API principale" });
    await expect.element(logs.getByText("First start", { exact: false })).toBeVisible();
    const pre = logs.getByText("First start", { exact: false }).element();
    // Opened on its last lines; then the reader goes up to its first ones.
    expect(pre.scrollTop).toBeGreaterThan(0);
    pre.scrollTop = 0;

    state = {
      ...state,
      applications: [{ ...state.applications[0]!, output: `${lines}First start\nSecond start\n` }],
    };
    await clock.until(() => pre.textContent?.includes("Second start"), 2000);

    expect(pre.scrollTop).toBe(0);
  });

  it("says why Dev cannot be read", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/dev", () =>
        HttpResponse.json(
          {
            statusCode: 503,
            problem: "executor_unavailable",
            message: "The executor does not answer",
          },
          { status: 503 },
        ),
      ),
    );
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Code déployé" });
    await expect
      .element(card.getByText("Le serveur d'exécution ne répond pas : réessayez dans un instant."))
      .toBeVisible();
  });

  it("keeps what Dev runs when it cannot be read again, and says why", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/dev", () =>
        down
          ? HttpResponse.json(
              {
                statusCode: 503,
                problem: "executor_unavailable",
                message: "The executor does not answer",
              },
              { status: 503 },
            )
          : HttpResponse.json(failed),
      ),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Code déployé" });
    await expect.element(card.getByText("aaaaaaa")).toBeVisible();

    down = true;
    const notice = card.getByRole("status").filter({ hasText: "Dev n'a pas pu être relu" });
    // Read again every 15 s while no deploy runs.
    await clock.until(() => notice.query(), 15_000);

    await expect
      .element(notice)
      .toHaveTextContent(
        "Dev n'a pas pu être relu : il est montré tel qu'il était. Le serveur d'exécution ne répond pas : réessayez dans un instant.",
      );
    await expect.element(card.getByText("aaaaaaa")).toBeVisible();
    await expect.element(card.getByRole("button", { name: "Redéployer" })).toBeEnabled();
    expect(card.getByRole("alert").elements()).toEqual([]);
  });

  // A Dev whose key was lost said only « L'outil n'a pas pu vérifier cet environnement », with
  // settings that had nothing to set (test of 2026-12-15, K1).
  it("says no key is kept, and what gives one: a deploy of Dev, the settings of another (K1)", async () => {
    const production = boutique.environments.find((each) => each.slug === "production")!;
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            environments: boutique.environments.map((each) =>
              each.id === production.id
                ? {
                    ...each,
                    deployments: each.deployments.map((one) => ({ ...one, keySetAt: null })),
                  }
                : each,
            ),
          },
        ],
      }),
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        HttpResponse.json({ statusCode: 404, message: "No key is kept" }, { status: 404 }),
      ),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    const alert = main.getByRole("alert");
    await expect
      .element(alert)
      .toMatchTextContent(
        /L'outil n'a plus la clé de Dev, sans laquelle rien ne s'y lit\. « Redéployer », ci-dessus, en refait une\./,
      );
    expect(alert.getByRole("link", { name: "Ouvrir les réglages" }).query()).toBeNull();

    await screen.router.navigate({ to: `/projects/boutique/environments/${production.slug}` });
    await expect
      .element(alert)
      .toMatchTextContent(
        new RegExp(
          `L'outil n'a pas la clé de ${production.name}\\. Donnez-la dans ses réglages\\.`,
        ),
      );
    await expect.element(alert.getByRole("link", { name: "Ouvrir les réglages" })).toBeVisible();
  });

  // Under « Dernier déploiement réussi », « Clé refusée : vérifiez la clé ADMIN_API_KEY », and a
  // link to replace a key nobody but the tool has; green by itself 15 s later (test of 2026-12-15,
  // K3).
  it("never asks to replace the key the tool keeps, and reads Dev again once it is deployed (K3)", async () => {
    const refused: EnvironmentHealth = {
      ...health,
      applications: health.applications.map((each) => ({
        applicationId: each.applicationId,
        state: "refused",
        message: "The key was refused",
        self: null,
        revision: null,
        http: null,
        figures: null,
      })),
      environment: { state: "unread", message: "No API answers" },
    };
    let state: DevState = { ...failed, job: deploy("running", [step("start", "running")]) };
    let deployed = false;
    worker.use(
      getReadDevMockHandler(() => state),
      getReadEnvironmentHealthMockHandler(() => (deployed ? health : refused)),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await expect
      .element(main.getByRole("alert"))
      .toMatchTextContent(/Dev n'a pas encore la clé que l'outil garde pour lui/);
    expect(main.getByText(/vérifiez la clé ADMIN_API_KEY/).query()).toBeNull();
    expect(main.getByRole("link", { name: /Remplacer la clé/ }).query()).toBeNull();
    expect(main.getByRole("link", { name: "Ouvrir les réglages" }).query()).toBeNull();

    // Its deploy ends: its health is read at once, not at its next turn, 10 s after the last. The
    // clock of the polling goes on by itself too: well under these 10 s, or this proves nothing.
    deployed = true;
    state = { ...failed, job: deploy("passed", [step("start", "passed")]) };
    clock.advance(2000);
    await expect.element(main.getByRole("alert"), { timeout: 3000 }).not.toBeInTheDocument();
    await expect.element(screen.getByRole("region", { name: "Santé" })).toBeVisible();
  });

  it("shows nothing of it in an environment the tool does not deploy", async () => {
    const screen = await renderApp("/projects/boutique/environments/local");
    await expect.element(screen.getByRole("region", { name: "Santé" })).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Code déployé" }))
      .not.toBeInTheDocument();
  });
});
