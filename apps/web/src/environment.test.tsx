import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import {
  getCheckEnvironmentMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
} from "#src/api/generated/api.msw";
import { STATE_INTERVAL_MS } from "#src/components/app-sidebar";
import {
  engine,
  LOCAL,
  OTHER_RUN,
  project,
  PROJECT,
  runs,
  up,
  workflows,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(up),
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
);

const page = `/projects/${PROJECT}/environments/${LOCAL}`;

describe("the overview of an environment", () => {
  it("counts what needs a look, as the project counted it", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await expect.element(main.getByRole("heading", { name: "Local", level: 1 })).toBeVisible();
    await expect.element(main.getByText("API d'administration v1, révision 1")).toBeVisible();
    const tile = (label: string) =>
      main.getByText(label, { exact: true }).first().element().parentElement!;
    await expect.element(main.getByText("Échoués en 24 h")).toBeVisible();
    expect(tile("Échoués en 24 h").textContent).toContain("3");
    expect(tile("Lancés en 24 h").textContent).toContain("30");
    expect(tile("En cours").textContent).toContain("2");
    await expect.element(main.getByText("1 en attente, 0 en sommeil")).toBeVisible();
  });

  it("shows how the engine is doing: its outbox, its late wake-ups, its leases, its workers", async () => {
    const screen = await renderApp(page);
    const section = screen.getByRole("region", { name: "Moteur" });

    await expect.element(section.getByText("Émissions à distribuer")).toBeVisible();
    expect(
      section.getByText("Émissions à distribuer").element().nextElementSibling?.textContent,
    ).toMatch(/^2/);
    await expect.element(section.getByText("2 en cours")).toBeVisible();
    await expect.element(section.getByText(/worker-1 \(2\)/)).toBeVisible();
  });

  it("says a project of revision 0 gives no state of its engine", async () => {
    worker.use(getCheckEnvironmentMockHandler({ ...up, counts: "all", recent: null, revision: 0 }));
    const screen = await renderApp(page);

    await expect.element(screen.getByText(/ne donne pas l'état de son moteur/)).toBeVisible();
    await expect.element(screen.getByText("Échoués, depuis le début")).toBeVisible();
  });

  it("leaves out the last run of the workflows of a project of revision 0, which does not give it", async () => {
    worker.use(
      getCheckEnvironmentMockHandler({ ...up, counts: "all", recent: null, revision: 0 }),
      // Revision 0 counts every run by status, and gives neither its last 24 hours nor its last run.
      getListEnvironmentWorkflowsMockHandler({
        workflows: workflows.workflows.map(({ slug, name, enabled, currentVersion, versions }) => ({
          slug,
          name,
          enabled,
          currentVersion,
          versions,
          runs: { completed: 90, failed: 7 },
        })),
      }),
    );
    const screen = await renderApp(page);
    const table = screen.getByRole("region", { name: "Workflows" });

    await expect.element(table.getByText("fulfill-order")).toBeVisible();
    await expect.element(table.getByText("Runs par statut")).toBeVisible();
    expect(table.getByText("Dernier run").elements()).toEqual([]);
    expect(table.getByText("—", { exact: true }).elements()).toEqual([]);
  });

  it("reads its workflows and its last failures again with its tiles, without a switch of tab", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const screen = await renderApp(page);
    const failures = screen.getByRole("region", { name: "Derniers échecs" });
    const table = screen.getByRole("region", { name: "Workflows" });
    await expect.element(failures.getByText("fulfill-order")).toBeVisible();
    await expect.element(table.getByText("fulfill-order")).toBeVisible();

    worker.use(
      getListEnvironmentRunsMockHandler({
        runs: [{ ...runs.runs[0]!, id: OTHER_RUN, workflow: "pay-order" }, ...runs.runs],
        next: null,
      }),
      getListEnvironmentWorkflowsMockHandler({
        workflows: [...workflows.workflows, { ...workflows.workflows[1]!, slug: "pay-order" }],
      }),
    );
    vi.advanceTimersByTime(STATE_INTERVAL_MS);

    await expect.element(failures.getByText("pay-order")).toBeVisible();
    await expect.element(table.getByText("pay-order")).toBeVisible();
  });

  it("lists the workflows, their versions, their active runs and their last 24 hours", async () => {
    const screen = await renderApp(page);
    const table = screen.getByRole("region", { name: "Workflows" });

    await expect.element(table.getByText("fulfill-order")).toBeVisible();
    await expect.element(table.getByText("Préparer la commande")).toBeVisible();
    await expect.element(table.getByText("+1")).toBeVisible();
    const fulfill = table.getByRole("row").nth(1);
    await expect.element(fulfill.getByRole("cell").nth(4)).toHaveTextContent("25");
    await expect.element(fulfill.getByRole("cell").nth(5)).toHaveTextContent("3");
    await expect.element(table.getByText("désactivé")).toBeVisible();
    await expect
      .element(table.getByRole("link", { name: "Les runs de fulfill-order" }))
      .toHaveAttribute("href", expect.stringContaining("workflow=fulfill-order"));
  });

  it("lists the last failures, asked of the project by status", async () => {
    let asked = "";
    worker.use(
      getListEnvironmentRunsMockHandler(({ request }) => {
        asked = new URL(request.url).search;
        return runs;
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("region", { name: "Derniers échecs" }).getByRole("link").first())
      .toBeVisible();
    expect(asked).toContain("status=failed");
  });

  it("gives the focus to the heading of a section that loads on a retry", async () => {
    let asked = 0;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/workflows", () => {
        asked += 1;
        return asked === 1
          ? HttpResponse.json(
              { statusCode: 502, problem: "unreachable", message: "did not answer" },
              { status: 502 },
            )
          : HttpResponse.json(workflows);
      }),
    );
    const screen = await renderApp(page);
    const table = screen.getByRole("region", { name: "Workflows" });
    const retry = table.getByRole("button", { name: "Réessayer" });
    await expect.element(retry).toBeVisible();

    retry.element().focus();
    await userEvent.keyboard("{Enter}");

    await expect.element(table.getByText("fulfill-order")).toBeVisible();
    await expect.poll(() => document.activeElement?.id).toBe("workflows");
  });

  it("says what is wrong with an environment that cannot be read", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/state", () =>
        HttpResponse.json({ state: "closed", message: "The admin API is closed" }),
      ),
    );
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("main").getByRole("alert"))
      .toMatchTextContent(/API d'administration fermée/);
  });

  it("says an environment the project does not have, with the way home", async () => {
    const screen = await renderApp(
      `/projects/${PROJECT}/environments/0198f0b2-0000-7000-8000-0000000000ff`,
    );

    await expect
      .element(screen.getByRole("heading", { name: "Environnement introuvable", level: 1 }))
      .toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Revenir aux projets" })).toBeVisible();
  });
});
