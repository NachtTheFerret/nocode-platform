import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { LOCAL, linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

/** A repository whose default branch, « main », is not among its branches. */
const withoutDefault: Repository = {
  ...linkedRepository,
  workspace: {
    defaultBranch: "main",
    branches: [
      { name: "develop", head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" },
      { name: "feature/notify", head: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432" },
    ],
  },
};

const withDefault: Repository = {
  ...linkedRepository,
  workspace: {
    defaultBranch: "main",
    branches: [{ name: "main", head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" }],
  },
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(withoutDefault)),
  http.get("*/projects/:projectId/repository/drafts", ({ request }) =>
    HttpResponse.json({
      branch: new URL(request.url).searchParams.get("branch"),
      head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
      drafts: [],
    }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json({
      branch: url.searchParams.get("branch"),
      path: url.searchParams.get("path") ?? "",
      entries: [{ name: "README.md", path: "README.md", type: "file", size: 10 }],
    });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json({
      branch: url.searchParams.get("branch"),
      path: url.searchParams.get("path"),
      sha: "a".repeat(40),
      commit: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
      size: 10,
      encoding: "utf-8",
      content: "# Boutique\n",
    });
  }),
);

const editor = "/projects/boutique/editor";

describe("a branch of the editor that is not in the repository", () => {
  it("says the default branch is missing, and opens one of those there are", async () => {
    const screen = await renderApp(editor);

    await expect
      .element(screen.getByRole("heading", { name: "Branche introuvable", level: 1 }))
      .toBeVisible();
    await expect.element(screen.getByText(/La branche par défaut du dépôt/)).toBeVisible();
    // Not a way back to the page it is on.
    await expect.element(screen.getByRole("link", { name: "Ouvrir main" })).not.toBeInTheDocument();
    const branches = screen.getByRole("list", { name: "Branches du dépôt" });
    await expect
      .element(branches.getByRole("link", { name: "feature/notify" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=feature%2Fnotify");
    const develop = branches.getByRole("link", { name: "develop" });
    await expect
      .element(develop)
      .toHaveAttribute("href", "/projects/boutique/editor?branch=develop");

    await develop.click();
    await expect.poll(() => screen.router.state.location.search).toEqual({ branch: "develop" });
    await expect
      .element(screen.getByRole("tree", { name: "Fichiers de la branche develop" }))
      .toBeVisible();
  });

  it("says the default branch is missing too, when another one is asked", async () => {
    const screen = await renderApp(`${editor}?branch=old`);

    await expect
      .element(screen.getByRole("heading", { name: "Branche introuvable", level: 1 }))
      .toBeVisible();
    await expect.element(screen.getByText(/n'existe pas non plus/)).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Ouvrir main" })).not.toBeInTheDocument();
    await expect
      .element(
        screen
          .getByRole("list", { name: "Branches du dépôt" })
          .getByRole("link", { name: "develop" }),
      )
      .toHaveAttribute("href", "/projects/boutique/editor?branch=develop");
  });

  it("keeps the test mode in the branches it lists", async () => {
    const screen = await renderApp(`${editor}?test=true`);

    await expect
      .element(
        screen
          .getByRole("list", { name: "Branches du dépôt" })
          .getByRole("link", { name: "develop" }),
      )
      .toHaveAttribute("href", "/projects/boutique/editor?branch=develop&test=true");
  });

  it("keeps the test mode in the way back to the default branch", async () => {
    worker.use(http.get("*/projects/:projectId/repository", () => HttpResponse.json(withDefault)));
    const screen = await renderApp(`${editor}?branch=old&test=true`);

    await expect
      .element(screen.getByRole("heading", { name: "Branche introuvable", level: 1 }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir main" }))
      .toHaveAttribute("href", "/projects/boutique/editor?test=true");
  });
});

/** Boutique, whose Local runs the branch « dev », as every project comes (ADR 0020). */
const withLocal = {
  ...project,
  environments: project.environments.map((environment) =>
    environment.id === LOCAL
      ? { ...environment, readByBrowser: true, branch: "dev", deployments: [] }
      : environment,
  ),
};

/** A repository with « main », protected by Production, and « dev », where the work is done. */
const withDev: Repository = {
  ...linkedRepository,
  workspace: {
    defaultBranch: "main",
    branches: [
      { name: "dev", head: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432" },
      { name: "main", head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" },
    ],
  },
};

describe("the branch the editor opens on", () => {
  it("is that of Local when the repository has it", async () => {
    worker.use(
      getListProjectsMockHandler({ projects: [withLocal] }),
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(withDev)),
    );
    const screen = await renderApp(editor);

    await expect
      .element(screen.getByRole("tree", { name: "Fichiers de la branche dev" }))
      .toBeVisible();
    expect(screen.router.state.location.search).toEqual({});
  });

  it("is the default branch when the repository has not that of Local", async () => {
    worker.use(
      getListProjectsMockHandler({ projects: [withLocal] }),
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(withDefault)),
    );
    const screen = await renderApp(editor);

    await expect
      .element(screen.getByRole("tree", { name: "Fichiers de la branche main" }))
      .toBeVisible();
  });

  it("leads back to it from a branch that is not there", async () => {
    worker.use(
      getListProjectsMockHandler({ projects: [withLocal] }),
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(withDev)),
    );
    const screen = await renderApp(`${editor}?branch=old`);

    await expect
      .element(screen.getByRole("heading", { name: "Branche introuvable", level: 1 }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir dev" }))
      .toHaveAttribute("href", "/projects/boutique/editor");
  });
});

/** Boutique, whose first environment is a Dev the executor runs: one the test mode drives. */
const testable = {
  ...project,
  environments: project.environments.map((environment) =>
    environment.id === LOCAL
      ? { ...environment, slug: "dev", name: "Dev", deployedByTool: true }
      : environment,
  ),
};

describe("the test mode button of the editor", () => {
  it("keeps the branch and the file, and leaves the test mode without a trace in the address", async () => {
    worker.use(
      getListProjectsMockHandler({ projects: [testable] }),
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(withDefault)),
    );
    const screen = await renderApp(`${editor}?branch=main&path=README.md`);

    await expect
      .element(screen.getByRole("link", { name: "Tester" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=main&path=README.md&test=true");
    await screen.unmount();

    const testing = await renderApp(`${editor}?branch=main&path=README.md&test=true`);
    await expect
      .element(testing.getByRole("link", { name: "Quitter le mode test" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=main&path=README.md");
  });
});
