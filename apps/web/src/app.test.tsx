import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import {
  getCheckEnvironmentMockHandler,
  getCreateProjectMockHandler,
  getListProjectsMockHandler,
} from "#src/api/generated/api.msw";
import type { Project } from "#src/api/generated/api.schemas";
import { LOCAL, PRODUCTION, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

// The whole SPA, routes included, against MSW.

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(({ params }) =>
    params.environmentId === LOCAL
      ? { state: "up", runs: { running: 2, failed: 1, completed: 9 }, workflows: 3 }
      : { state: "unreachable", message: "api.boutique.example did not answer within 5 s" },
  ),
);

describe("an address that names no page", () => {
  it("says so, with the way home", async () => {
    const screen = await renderApp("/an/old/link");
    await expect.element(screen.getByRole("heading", { name: "Page introuvable" })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Revenir à l'accueil" })).toBeVisible();
  });
});

describe("the home page", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it("lists the projects, and how each environment is doing", async () => {
    const screen = await renderApp("/");

    await expect.element(screen.getByRole("link", { name: "Boutique" })).toBeVisible();
    await expect.element(screen.getByText("2 en cours")).toBeVisible();
    await expect.element(screen.getByText("1 échoué")).toBeVisible();
    await expect.element(screen.getByText("Injoignable : pas de réponse")).toBeVisible();
    // Nothing is said of the runs that went well: what needs a look comes first.
    expect(screen.getByText(/9/).elements()).toEqual([]);
  });

  it("says when an environment has nothing running and nothing failed", async () => {
    worker.use(
      getCheckEnvironmentMockHandler({ state: "up", runs: { completed: 4 }, workflows: 1 }),
    );
    const screen = await renderApp("/");

    await expect.element(screen.getByText("Rien en cours, rien en échec").first()).toBeVisible();
  });

  it("says when an environment can no longer be checked, not how it was", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/state", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json({ state: "up", runs: { completed: 4 }, workflows: 1 }),
      ),
    );
    const screen = await renderApp("/");
    await expect.element(screen.getByText("Rien en cours, rien en échec").first()).toBeVisible();

    down = true;
    // Back to the tab: each environment is checked again.
    focusManager.setFocused(true);

    const failed = screen.getByText("L'outil n'a pas pu vérifier cet environnement");
    await expect.poll(() => failed.elements().length).toBe(2);
    expect(screen.getByText("Rien en cours, rien en échec").elements()).toEqual([]);
  });

  it("invites to create the first project", async () => {
    worker.use(getListProjectsMockHandler({ projects: [] }));
    const screen = await renderApp("/");

    await expect
      .element(screen.getByText("Aucun projet pour l'instant : créez le premier."))
      .toBeVisible();
  });

  it("creates a project and opens its page", async () => {
    const created: Project = { ...project, id: PRODUCTION, name: "Support", environments: [] };
    let projects = [project];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getCreateProjectMockHandler(async ({ request }) => {
        expect(await request.json()).toEqual({ name: "Support" });
        projects = [...projects, created];
        return created;
      }),
    );
    const screen = await renderApp("/");

    await screen.getByRole("textbox", { name: "Nom" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(screen.getByRole("heading", { name: "Support", level: 1 })).toBeVisible();
    await expect.element(screen.getByText(/pas encore d'environnement/)).toBeVisible();
  });

  it("refuses a project without a name, before asking the API", async () => {
    const screen = await renderApp("/");

    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(screen.getByText("Donnez un nom au projet")).toBeVisible();
  });

  it("says the projects could not load, then loads them on a retry", async () => {
    worker.use(
      http.get("*/projects", () => new HttpResponse(null, { status: 503 }), { once: true }),
    );
    const screen = await renderApp("/");

    await expect.element(screen.getByRole("alert")).toMatchTextContent(/n'ont pas pu se charger/);
    await screen.getByRole("button", { name: "Réessayer" }).click();
    await expect.element(screen.getByRole("link", { name: "Boutique" })).toBeVisible();
  });
});
