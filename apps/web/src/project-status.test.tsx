import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, localRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(getListProjectsMockHandler({ projects: [project] }));

const repositoryOf = (repository: Repository) =>
  worker.use(http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)));

const statusOf = (screen: Awaited<ReturnType<typeof renderApp>>) =>
  screen.getByRole("group", { name: "État du projet" });

const SETTINGS = "/projects/boutique/settings?tab=repository";

describe("the state of a project, in the header of its pages", () => {
  it("shows a server that answers and a remote as icons alone, the whole message in their names", async () => {
    repositoryOf(linkedRepository);
    const screen = await renderApp("/projects/boutique");
    const status = statusOf(screen);

    const server = status.getByRole("link", { name: "Serveur d'exécution : prêt" });
    await expect.element(server).toBeVisible();
    await expect.element(server).toHaveAttribute("href", SETTINGS);
    await expect.element(server).toHaveAttribute("title", "Serveur d'exécution : prêt");
    const remote = status.getByRole("link", {
      name: /^Dépôt distant : https:\/\/github\.com\/equipe\/boutique\.git, relu /,
    });
    await expect.element(remote).toBeVisible();
    // All is well: no word beside the icons.
    expect(status.element().textContent).toBe("");
  });

  it("says a project has no repository yet, a word beside its icon", async () => {
    const screen = await renderApp("/projects/boutique");
    const status = statusOf(screen);

    const badge = status.getByRole("link", {
      name: "Pas de dépôt : Ce projet n'a pas encore de dépôt : créez-le pour écrire son code.",
    });
    await expect.element(badge).toBeVisible();
    await expect.element(badge).toHaveTextContent("Pas de dépôt");
    await expect.element(badge).toHaveAttribute("href", SETTINGS);
    // Without a repository, the execution server is not asked: nothing is said of it.
    expect(status.element().querySelectorAll("a")).toHaveLength(1);
  });

  it("says the execution server does not answer, and that the code has no remote", async () => {
    repositoryOf({ ...localRepository, workspace: null });
    const screen = await renderApp("/projects/boutique");
    const status = statusOf(screen);

    await expect
      .element(
        status.getByRole("link", {
          name: /^Serveur injoignable : Le serveur d'exécution ne répond pas/,
        }),
      )
      .toHaveTextContent("Serveur injoignable");
    await expect
      .element(
        status.getByRole("link", {
          name: /^Sans dépôt distant : Le code n'existe que sur le serveur d'exécution/,
        }),
      )
      .toHaveTextContent("Sans dépôt distant");
  });

  it("is on the pages of an environment too, and on no page of no project", async () => {
    repositoryOf(localRepository);
    const screen = await renderApp("/projects/boutique/environments/local/settings");
    await expect
      .element(statusOf(screen).getByRole("link", { name: /^Sans dépôt distant/ }))
      .toBeVisible();

    // The settings of the tool: a page of no project.
    await screen.router.navigate({ to: "/settings" });
    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();
    await expect
      .element(screen.getByRole("group", { name: "État du projet" }))
      .not.toBeInTheDocument();
  });

  it("shows only what is wrong on a phone, an icon each", async () => {
    await browser.viewport(390, 844);
    onTestFinished(() => browser.viewport(1280, 800));
    repositoryOf(localRepository);
    const screen = await renderApp("/projects/boutique");
    const status = statusOf(screen);

    const remote = status.getByRole("link", { name: /^Sans dépôt distant/ });
    await expect.element(remote).toBeVisible();
    expect(status.element().querySelectorAll("a")).toHaveLength(1);
    expect(status.element().textContent).toBe("");
  });
});
