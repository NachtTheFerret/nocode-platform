import { focusManager } from "@tanstack/react-query";
import { delay, HttpResponse, http } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import {
  getAddEnvironmentMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
} from "#src/api/generated/api.msw";
import { LOCAL, PRODUCTION, project, PROJECT, RUN, runs, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
);

const page = `/projects/${PROJECT}`;

describe("the page of a project", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it("shows the runs of its first environment, their status in words", async () => {
    const screen = await renderApp(page);

    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Local" }))
      .toHaveAttribute("aria-current", "page");
    await expect.element(screen.getByRole("link", { name: "fulfill-order" })).toBeVisible();
    await expect.element(screen.getByRole("cell", { name: "Échoué" })).toBeVisible();
    await expect.element(screen.getByRole("cell", { name: "1,2 s" })).toBeVisible();
  });

  it("shows the runs of another environment from its tab", async () => {
    worker.use(
      getListEnvironmentRunsMockHandler(({ params }) =>
        params.environmentId === PRODUCTION
          ? { runs: [{ ...runs.runs[0]!, workflow: "ship-order", status: "waiting" }], next: null }
          : runs,
      ),
    );
    const screen = await renderApp(page);

    await screen.getByRole("link", { name: "Production" }).click();

    await expect.element(screen.getByRole("link", { name: "ship-order" })).toBeVisible();
    await expect.element(screen.getByText("Attend un événement").last()).toBeVisible();
  });

  it("says what is wrong with an environment that cannot be read", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", () =>
        HttpResponse.json(
          { statusCode: 502, problem: "refused", message: "The admin API refuses this key" },
          { status: 502 },
        ),
      ),
    );
    const screen = await renderApp(page);

    await expect.element(screen.getByRole("alert")).toMatchTextContent(/Clé refusée/);
  });

  it("filters the runs by status, and asks the environment for these only", async () => {
    const asked: string[] = [];
    worker.use(
      getListEnvironmentRunsMockHandler(({ request }) => {
        asked.push(new URL(request.url).search);
        return runs;
      }),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("link", { name: "fulfill-order" })).toBeVisible();

    await screen.getByRole("combobox", { name: "Statut" }).selectOptions("Échoué");

    await expect.poll(() => asked.at(-1)).toBe("?status=failed");
  });

  it("offers only the statuses a project filters on today, not the pause still to come", async () => {
    const screen = await renderApp(page);

    const options = screen.getByRole("combobox", { name: "Statut" }).getByRole("option");
    await expect.element(options.first()).toBeInTheDocument();
    const labels = options.elements().map((option) => option.textContent);
    expect(labels).toContain("Échoué");
    expect(labels).not.toContain("En pause");
  });

  it("pages to the older runs", async () => {
    const asked: string[] = [];
    worker.use(
      getListEnvironmentRunsMockHandler(({ request }) => {
        asked.push(new URL(request.url).search);
        return { ...runs, next: RUN };
      }),
    );
    const screen = await renderApp(page);

    await screen.getByRole("link", { name: "Runs plus anciens" }).click();

    await expect.poll(() => asked.at(-1)).toBe(`?after=${RUN}`);
    await expect.element(screen.getByRole("link", { name: "Les plus récents" })).toBeVisible();
  });

  it("says when an environment has no run yet", async () => {
    worker.use(getListEnvironmentRunsMockHandler({ runs: [], next: null }));
    const screen = await renderApp(page);

    await expect.element(screen.getByText("Aucun run pour l'instant.")).toBeVisible();
  });

  it("adds an environment, and shows it", async () => {
    let projects = [{ ...project, environments: [] as typeof project.environments }];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getAddEnvironmentMockHandler(async ({ request }) => {
        expect(await request.json()).toEqual({
          name: "Local",
          url: "http://localhost:3000",
          key: "a-key-of-the-admin-api-for-the-tests-only",
        });
        projects = [project];
        return project.environments[0]!;
      }),
    );
    const screen = await renderApp(page);

    await screen.getByRole("textbox", { name: "Nom" }).fill("Local");
    await screen.getByRole("textbox", { name: "Adresse de l'API" }).fill("http://localhost:3000/");
    await screen
      .getByLabelText("Clé d'administration")
      .fill("a-key-of-the-admin-api-for-the-tests-only");
    await screen.getByRole("button", { name: "Ajouter" }).click();

    await expect
      .element(screen.getByRole("link", { name: "Local" }))
      .toHaveAttribute("aria-current", "page");
  });

  it("says a name already taken, and a key too short before asking", async () => {
    worker.use(
      http.post("*/projects/:projectId/environments", () =>
        HttpResponse.json({ statusCode: 409, message: "taken" }, { status: 409 }),
      ),
    );
    const screen = await renderApp(page);
    await screen.getByRole("textbox", { name: "Nom" }).fill("Local");
    await screen.getByRole("textbox", { name: "Adresse de l'API" }).fill("http://localhost:3000");
    await screen.getByLabelText("Clé d'administration").fill("short");
    await screen.getByRole("button", { name: "Ajouter" }).click();

    await expect.element(screen.getByText(/32 caractères au moins/)).toBeVisible();

    await screen
      .getByLabelText("Clé d'administration")
      .fill("a-key-of-the-admin-api-for-the-tests-only");
    await screen.getByRole("button", { name: "Ajouter" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Ce projet a déjà un environnement de ce nom.");
  });

  it("keeps the page, and what is typed in it, when the projects fail to load again", async () => {
    let down = false;
    worker.use(
      http.get("*/projects", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json({ projects: [project] }),
      ),
      // It fails after the projects, so that their failure shows first.
      http.get("*/projects/:projectId/environments/:environmentId/runs", async () => {
        if (!down) {
          return HttpResponse.json(runs);
        }
        await delay(200);
        return HttpResponse.json(
          { statusCode: 502, problem: "unreachable", message: "did not answer" },
          { status: 502 },
        );
      }),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("link", { name: "fulfill-order" })).toBeVisible();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Staging");

    down = true;
    // Back to the tab: what is shown is read again.
    focusManager.setFocused(true);

    await expect.element(screen.getByRole("alert")).toMatchTextContent(/Injoignable/);
    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toHaveValue("Staging");
  });

  it("says a project that does not exist", async () => {
    const screen = await renderApp(`/projects/${LOCAL}`);

    await expect.element(screen.getByRole("heading", { name: "Projet introuvable" })).toBeVisible();
  });
});
