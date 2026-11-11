import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import { getListProjectsQueryKey } from "#src/api/generated/api";
import {
  getAddEnvironmentMockHandler,
  getCheckEnvironmentMockHandler,
  getListProjectsMockHandler,
} from "#src/api/generated/api.msw";
import { LOCAL, PRODUCTION, project, PROJECT, up } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(({ params }) =>
    params.environmentId === LOCAL
      ? up
      : { state: "refused", message: "The admin API refuses this key" },
  ),
);

const page = `/projects/${PROJECT}`;

describe("the page of a project", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it("shows each environment, its address, its state and the revision it serves", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await expect.element(main.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await expect.element(main.getByRole("heading", { name: "Local", level: 2 })).toBeVisible();
    await expect.element(main.getByText("http://localhost:3000")).toBeVisible();
    await expect.element(main.getByText("révision 1")).toBeVisible();
    await expect
      .element(main.getByText("Clé refusée : vérifiez la clé ADMIN_API_KEY"))
      .toBeVisible();
  });

  it("names the environment each action of a card acts on", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await expect.element(main.getByRole("heading", { name: "Production", level: 2 })).toBeVisible();

    await expect
      .element(main.getByRole("button", { name: "Vue d'ensemble de Production" }))
      .toBeVisible();
    await expect
      .element(main.getByRole("button", { name: "Les runs de Production" }))
      .toBeVisible();
    await main.getByRole("button", { name: "Retirer l'environnement Local…" }).click();
    await expect
      .element(main.getByRole("button", { name: "Garder l'environnement Local" }))
      .toBeVisible();
  });

  it("says when an environment can no longer be checked, without what it served before", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/state", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(up),
      ),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await expect.element(main.getByText("révision 1").first()).toBeVisible();

    down = true;
    // Back to the tab: each environment is checked again.
    focusManager.setFocused(true);

    await expect
      .poll(() => main.getByText("L'outil n'a pas pu vérifier cet environnement").elements().length)
      .toBe(2);
    expect(main.getByText("révision 1").elements()).toEqual([]);
    expect(main.getByText("Workflows", { exact: true }).elements()).toEqual([]);
  });

  it("adds an environment, and opens it", async () => {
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

    await expect.element(screen.getByRole("heading", { name: "Local", level: 1 })).toBeVisible();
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
      .element(screen.getByRole("main").getByRole("alert"))
      .toHaveTextContent("Ce projet a déjà un environnement de ce nom.");
  });

  it("removes an environment in two clicks", async () => {
    let projects = [project];
    let removed = false;
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      http.delete("*/projects/:projectId/environments/:environmentId", ({ params }) => {
        removed = params.environmentId === PRODUCTION;
        projects = [{ ...project, environments: [project.environments[0]!] }];
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: "Retirer l'environnement Production…" }).click();
    await screen.getByRole("button", { name: "Retirer Production" }).click();

    await expect.poll(() => removed).toBe(true);
    await expect
      .poll(
        () =>
          screen.getByRole("main").getByRole("heading", { name: "Production" }).elements().length,
      )
      .toBe(0);
  });

  it("keeps the page, and what is typed in it, when the projects fail to load again", async () => {
    let down = false;
    worker.use(
      http.get("*/projects", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json({ projects: [project] }),
      ),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("main").getByRole("heading", { name: "Local", level: 2 }))
      .toBeVisible();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Staging");

    down = true;
    // Back to the tab: what is shown is read again.
    focusManager.setFocused(true);

    await expect
      .poll(() => screen.queryClient.getQueryState(getListProjectsQueryKey())?.status)
      .toBe("error");
    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toHaveValue("Staging");
  });

  it("says a project that does not exist", async () => {
    const screen = await renderApp(`/projects/${LOCAL}`);

    await expect.element(screen.getByRole("heading", { name: "Projet introuvable" })).toBeVisible();
  });
});
