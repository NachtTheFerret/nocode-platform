import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  getCheckEnvironmentMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
} from "#src/api/generated/api.msw";
import { POLL_MS } from "#src/lib/polling";
import { engine, LOCAL, project, PROJECT, runs, up, workflows } from "#src/test-fixtures";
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
    /** The number of a tile, alone: « 3 » must not pass for 13, 23 or 30. */
    const tile = (label: string) =>
      [...main.element().querySelectorAll("dt")]
        // Its label as read: « 24 h » holds a no-break space.
        .find((term) => term.textContent?.replace(/\s+/g, " ").trim() === label)
        ?.nextElementSibling?.textContent?.trim();
    await expect.element(main.getByText("Échoués en 24 h")).toBeVisible();
    expect(tile("Échoués en 24 h")).toBe("3");
    expect(tile("Lancés en 24 h")).toBe("30");
    expect(tile("En cours")).toBe("2");
    expect(tile("En file")).toBe("0");
    expect(tile("Dormants")).toBe("1");
    expect(tile("En pause")).toBe("0");
    await expect.element(main.getByText("1 en attente, 0 en sommeil")).toBeVisible();
  });

  it("shows how the engine is doing: its outbox, its late wake-ups, its leases, its workers", async () => {
    const screen = await renderApp(page);
    const section = screen.getByRole("region", { name: "Moteur" });
    const value = (label: string) =>
      section.getByText(label, { exact: true }).element().nextElementSibling?.textContent;

    await expect.element(section.getByText("worker-1")).toBeVisible();
    expect(value("Émissions à distribuer")).toMatch(/^2la plus vieille il y a 1 seconde$/);
    expect(value("Réveils en retard (plus de 5 s)")).toMatch(/^1dû il y a 2 minutes$/);
    expect(value("Baux en cours")).toBe("2");
    expect(value("Attentes ouvertes")).toBe("1");
    await expect.element(section.getByRole("listitem")).toHaveTextContent("worker-1 · 2 runs");
  });

  it("dates what the engine waits for with the clock of the page when the project gives none", async () => {
    const before = (ms: number) => new Date(Date.now() - ms).toISOString();
    worker.use(
      getReadEnvironmentEngineMockHandler({
        ...engine,
        now: null,
        outbox: { pending: 2, oldest: before(3 * 60_000) },
        overdue: { seconds: 5, runs: 1, oldest: before(2 * 60_000) },
      }),
    );
    const screen = await renderApp(page);
    const section = screen.getByRole("region", { name: "Moteur" });
    const value = (label: string) =>
      section.getByText(label, { exact: true }).element().nextElementSibling?.textContent;

    await expect.element(section.getByText("worker-1")).toBeVisible();
    expect(value("Émissions à distribuer")).toMatch(/^2en retardla plus vieille il y a 3 minutes$/);
    expect(value("Réveils en retard (plus de 5 s)")).toMatch(/^1dû il y a 2 minutes$/);
  });

  it("lists every worker that holds a run, one a line, its whole id", async () => {
    const long = "worker-5f2c9a1e-7b3d-4e8a-9c0f-2a1b3c4d5e6f";
    worker.use(
      getReadEnvironmentEngineMockHandler({
        ...engine,
        workers: [
          { worker: long, running: 3 },
          { worker: "worker-2", running: 1 },
        ],
      }),
    );
    const screen = await renderApp(page);
    const workers = screen.getByRole("region", { name: "Moteur" }).getByRole("listitem");

    await expect.element(workers.first()).toHaveTextContent(`${long} · 3 runs`);
    await expect.element(workers.nth(1)).toHaveTextContent("worker-2 · 1 run");
    // Read in full, not only in a tooltip that a touch screen cannot open.
    const id = workers.first().getByText(long).element();
    expect(id.scrollWidth).toBeLessThanOrEqual(id.clientWidth);
    expect(id.closest("[title]")).toBeNull();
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
    const table = screen.getByRole("table", { name: "Workflows" });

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
    const table = screen.getByRole("table", { name: "Workflows" });
    await expect.element(failures.getByText("fulfill-order")).toBeVisible();
    await expect.element(table.getByText("fulfill-order")).toBeVisible();

    // A run of its own: the list already has the others.
    const paid = "0198f0b2-0000-7000-8000-000000000006";
    worker.use(
      getListEnvironmentRunsMockHandler({
        runs: [{ ...runs.runs[0]!, id: paid, workflow: "pay-order" }, ...runs.runs],
        next: null,
      }),
      getListEnvironmentWorkflowsMockHandler({
        workflows: [...workflows.workflows, { ...workflows.workflows[1]!, slug: "pay-order" }],
      }),
    );
    vi.advanceTimersByTime(POLL_MS.environment);

    await expect.element(failures.getByText("pay-order")).toBeVisible();
    await expect.element(table.getByText("pay-order")).toBeVisible();
  });

  it("lists the workflows, their versions, their active runs and their last 24 hours", async () => {
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Workflows" });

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

  it("says a project with no workflow and no failure, rather than show empty blocks", async () => {
    worker.use(
      getListEnvironmentWorkflowsMockHandler({ workflows: [] }),
      getListEnvironmentRunsMockHandler({ runs: [], next: null }),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen
          .getByRole("region", { name: "Workflows" })
          .getByText("Aucun workflow : le projet n'en a synchronisé aucun."),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("region", { name: "Derniers échecs" }).getByText("Aucun run échoué."),
      )
      .toBeVisible();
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

  it("says the platform does not connect to the address of an environment, and why", async () => {
    const message =
      "http://169.254.169.254 leads to 169.254.169.254, an address the platform does not connect to: link-local (169.254.0.0/16), where clouds serve the metadata of their servers";
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/state", () =>
        HttpResponse.json({ state: "blocked", message }),
      ),
    );
    const screen = await renderApp(page);
    const alert = screen.getByRole("main").getByRole("alert");

    await expect
      .element(alert)
      .toMatchTextContent(/Adresse bloquée : l'outil ne se connecte pas à cette adresse/);
    await expect.element(alert).toMatchTextContent(message);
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

  // As the crumb of a project that is not there, and the title of the tab: not a name that is
  // still on its way.
  it("says « Environnement introuvable » in its crumb once the projects are read, and only then", async () => {
    const read = Promise.withResolvers<void>();
    worker.use(
      http.get("*/projects", async () => {
        await read.promise;
        return HttpResponse.json({ projects: [project] });
      }),
    );
    const screen = await renderApp(
      `/projects/${PROJECT}/environments/0198f0b2-0000-7000-8000-0000000000ff`,
    );
    const crumbs = screen.getByRole("navigation", { name: "Fil d'Ariane" });

    await expect.element(crumbs.getByText("Environnement", { exact: true })).toBeVisible();
    expect(screen.getByText(/introuvable/).query()).toBeNull();

    read.resolve();
    await expect
      .element(screen.getByRole("heading", { name: "Environnement introuvable", level: 1 }))
      .toBeVisible();
    await expect
      .element(crumbs.getByText("Environnement introuvable", { exact: true }))
      .toBeVisible();
    expect(crumbs.getByText("Environnement", { exact: true }).query()).toBeNull();
  });

  it("says « Environnement introuvable » in the crumbs of the runs of an environment the project does not have", async () => {
    const screen = await renderApp(
      `/projects/${PROJECT}/environments/0198f0b2-0000-7000-8000-0000000000ff/runs`,
    );

    await expect
      .element(
        screen
          .getByRole("navigation", { name: "Fil d'Ariane" })
          .getByRole("link", { name: "Environnement introuvable" }),
      )
      .toBeVisible();
  });
});
