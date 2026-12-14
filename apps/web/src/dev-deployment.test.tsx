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
import type { DevState, Job, Project } from "#src/api/generated/api.schemas";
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
    let asked = 0;
    worker.use(
      getReadDevMockHandler(() => state),
      getDeployDevMockHandler(() => {
        asked += 1;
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
    expect(asked).toBe(1);
    // Not twice at once.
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

  it("shows nothing of it in an environment the tool does not deploy", async () => {
    const screen = await renderApp("/projects/boutique/environments/local");
    await expect.element(screen.getByRole("region", { name: "Santé" })).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Code déployé" }))
      .not.toBeInTheDocument();
  });
});
