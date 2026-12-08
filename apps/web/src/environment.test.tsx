import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentRunMockHandler,
} from "#src/api/generated/api.msw";
import { POLL_MS } from "#src/lib/polling";
import { engine, healthFrom, project, RUN, run, runs, up, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentHealthMockHandler(healthFrom(up)),
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  // Each failure of the dashboard reads its run, for the step it failed at.
  getReadEnvironmentRunMockHandler(run),
);

const page = `/projects/boutique/environments/local`;

describe("the overview of an environment", () => {
  it("counts what needs a look, as the project counted it", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await expect
      .element(main.getByRole("heading", { name: "Tableau de bord", level: 1 }))
      .toBeVisible();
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
    const screen = await renderApp(`${page}/database?tab=engine`);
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
    const screen = await renderApp(`${page}/database?tab=engine`);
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
    const screen = await renderApp(`${page}/database?tab=engine`);
    const workers = screen.getByRole("region", { name: "Moteur" }).getByRole("listitem");

    await expect.element(workers.first()).toHaveTextContent(`${long} · 3 runs`);
    await expect.element(workers.nth(1)).toHaveTextContent("worker-2 · 1 run");
    // Read in full, not only in a tooltip that a touch screen cannot open.
    const id = workers.first().getByText(long).element();
    expect(id.scrollWidth).toBeLessThanOrEqual(id.clientWidth);
    expect(id.closest("[title]")).toBeNull();
  });

  it("says a project of revision 0 gives no state of its engine", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(
        healthFrom({ ...up, counts: "all", recent: null, revision: 0 }),
      ),
    );
    const screen = await renderApp(`${page}/database?tab=engine`);

    await expect.element(screen.getByText(/ne donne pas l'état de son moteur/)).toBeVisible();
  });

  it("reads its last failures again with its tiles, without a switch of tab", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const screen = await renderApp(page);
    const failures = screen.getByRole("region", { name: "Derniers échecs" });
    await expect.element(failures.getByText("fulfill-order")).toBeVisible();

    // A run of its own: the list already has the others.
    const paid = "0198f0b2-0000-7000-8000-000000000006";
    worker.use(
      getListEnvironmentRunsMockHandler({
        runs: [{ ...runs.runs[0]!, id: paid, workflow: "pay-order" }, ...runs.runs],
        next: null,
      }),
    );
    vi.advanceTimersByTime(POLL_MS.environment);

    await expect.element(failures.getByText("pay-order")).toBeVisible();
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

  it("lists its last ten failures, each with its workflow, the step it failed at and its error, whole on hover", async () => {
    let asked = "";
    worker.use(
      getListEnvironmentRunsMockHandler(({ request }) => {
        asked = new URL(request.url).search;
        return { runs: [runs.runs[0]!], next: null };
      }),
    );
    const screen = await renderApp(page);
    const line = screen.getByRole("region", { name: "Derniers échecs" }).getByRole("link");

    // Its parts are boxes of their own: a reader may put a space between them.
    await expect
      .element(line)
      .toHaveAccessibleName(/^fulfill-order\s*, à l'étape label\s*:\s*answered 500/);
    // Cut to its line, the whole of it on hover.
    await expect.element(line.getByTitle("answered 500")).toHaveTextContent("answered 500");
    expect(new URLSearchParams(asked).get("limit")).toBe("10");
  });

  it("takes the error of the run when no step failed", async () => {
    worker.use(
      getListEnvironmentRunsMockHandler({ runs: [runs.runs[0]!], next: null }),
      getReadEnvironmentRunMockHandler({
        ...run,
        steps: run.steps.filter((step) => step.status !== "failed"),
      }),
    );
    const screen = await renderApp(page);
    const line = screen.getByRole("region", { name: "Derniers échecs" }).getByRole("link");

    await expect
      .element(line)
      .toHaveAccessibleName(
        /^fulfill-order\s*:\s*POST https:\/\/carrier\.example\/labels answered 500/,
      );
  });

  it("says the workflow and the time of a failure whose run it cannot read, and leads to it", async () => {
    worker.use(
      getListEnvironmentRunsMockHandler({ runs: [runs.runs[0]!], next: null }),
      http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () =>
        HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(page);
    const line = screen.getByRole("region", { name: "Derniers échecs" }).getByRole("link");

    await expect.element(line.getByText("fulfill-order")).toBeVisible();
    await expect.element(line).toHaveAttribute("href", `${page}/runs/${RUN}`);
    expect(line.getByText(/answered/).elements()).toEqual([]);
  });

  it("says a project with no failure, rather than show an empty block", async () => {
    worker.use(getListEnvironmentRunsMockHandler({ runs: [], next: null }));
    const screen = await renderApp(page);

    await expect
      .element(
        screen.getByRole("region", { name: "Derniers échecs" }).getByText("Aucun run échoué."),
      )
      .toBeVisible();
  });

  it("says what is wrong with an environment that cannot be read", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(
        healthFrom({ state: "closed", message: "The admin API is closed" }),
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
    worker.use(getReadEnvironmentHealthMockHandler(healthFrom({ state: "blocked", message })));
    const screen = await renderApp(page);
    const alert = screen.getByRole("main").getByRole("alert");

    await expect
      .element(alert)
      .toMatchTextContent(/Adresse bloquée : l'outil ne se connecte pas à cette adresse/);
    await expect.element(alert).toMatchTextContent(message);
  });

  it("says an environment the project does not have, with the way home", async () => {
    const screen = await renderApp(
      `/projects/boutique/environments/0198f0b2-0000-7000-8000-0000000000ff`,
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
      `/projects/boutique/environments/0198f0b2-0000-7000-8000-0000000000ff`,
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
      `/projects/boutique/environments/0198f0b2-0000-7000-8000-0000000000ff/runs`,
    );

    await expect
      .element(
        screen
          .getByRole("navigation", { name: "Fil d'Ariane" })
          .getByRole("link", { name: "Environnement introuvable" }),
      )
      .toBeVisible();
  });

  it.each([
    ["its runs", "/runs"],
    ["one of its runs", `/runs/${RUN}`],
  ])(
    "says an environment the project does not have on the page of %s, with the way home",
    async (_, path) => {
      const screen = await renderApp(
        `/projects/boutique/environments/0198f0b2-0000-7000-8000-0000000000ff${path}`,
      );

      await expect
        .element(screen.getByRole("heading", { name: "Environnement introuvable", level: 1 }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("main").getByRole("link", { name: "Revenir aux projets" }))
        .toBeVisible();
    },
  );

  it.each([
    ["its runs", "/runs"],
    ["one of its runs", `/runs/${RUN}`],
  ])(
    "offers to read the projects again on the page of %s when they could not be read",
    async (_, path) => {
      worker.use(
        http.get("*/projects", () =>
          HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 }),
        ),
      );
      const screen = await renderApp(`${page}${path}`);

      await expect
        .element(screen.getByRole("main").getByRole("button", { name: "Réessayer" }))
        .toBeVisible();
    },
  );
});
