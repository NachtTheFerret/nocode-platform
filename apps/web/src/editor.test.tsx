import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository, RepositoryTree } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";

const repository: Repository = {
  ...linkedRepository,
  workspace: {
    defaultBranch: "main",
    branches: [
      { name: "feature/notify", head: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432" },
      { name: "main", head: HEAD },
    ],
  },
};

const folder = (type: "folder", path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type,
  size: null,
});
const file = (path: string, size = 10) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "file" as const,
  size,
});

/** The folders of the branch, by path. */
const trees: Record<string, RepositoryTree["entries"]> = {
  "": [
    folder("folder", "apps"),
    file("package.json"),
    file("pnpm-lock.yaml"),
    file("logo.png"),
    file("huge.json"),
  ],
  apps: [folder("folder", "apps/api")],
  "apps/api": [file("apps/api/app.module.ts"), file("apps/api/missing.ts")],
};

const MODULE =
  'import { Module } from "@nestjs/common";\n\n@Module({})\nexport class AppModule {}\n';
const files: Record<string, string> = {
  "apps/api/app.module.ts": MODULE,
  "package.json": '{\n  "name": "boutique"\n}\n',
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
};

/** What the explorer asked for: the branch and folder of each read. */
const asked: string[] = [];

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const url = new URL(request.url);
    const path = url.searchParams.get("path") ?? "";
    asked.push(`${url.searchParams.get("branch")}:${path}`);
    const entries = trees[path];
    return entries
      ? HttpResponse.json({ branch: url.searchParams.get("branch"), path, entries })
      : HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No folder" },
          { status: 404 },
        );
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const url = new URL(request.url);
    const path = url.searchParams.get("path")!;
    const base = {
      branch: url.searchParams.get("branch"),
      path,
      sha: "a".repeat(40),
      commit: HEAD,
    };
    if (path === "logo.png") {
      return HttpResponse.json({ ...base, size: 2048, encoding: "binary", content: null });
    }
    if (path === "huge.json") {
      return HttpResponse.json(
        { statusCode: 413, problem: "too_large", message: "Too large" },
        { status: 413 },
      );
    }
    const content = files[path];
    return content === undefined
      ? HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No file" },
          { status: 404 },
        )
      : HttpResponse.json({ ...base, size: content.length, encoding: "utf-8", content });
  }),
);

const editor = "/projects/boutique/editor";

const editorText = () => document.querySelector(".cm-content")?.textContent ?? "";

describe("the editor of a project", () => {
  it("opens a file from the tree, reading each folder as it opens", async () => {
    asked.length = 0;
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree", { name: "Fichiers de la branche main" });
    await expect.element(tree.getByRole("treeitem", { name: "package.json" })).toBeVisible();
    expect(asked).toEqual(["main:"]);

    await tree.getByRole("treeitem", { name: "apps" }).click();
    await tree.getByRole("treeitem", { name: "api" }).click();
    await tree.getByRole("treeitem", { name: "app.module.ts" }).click();

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({
        path: "apps/api/app.module.ts",
      });
    await expect.poll(editorText).toContain("export class AppModule {}");
    await expect
      .element(screen.getByRole("heading", { name: "app.module.ts", level: 1 }))
      .toBeVisible();
    await expect.element(screen.getByText("TypeScript", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Ln 1, Col 1")).toBeVisible();
    await expect
      .element(tree.getByRole("treeitem", { name: "app.module.ts" }))
      .toHaveAttribute("aria-selected", "true");
    expect(asked).toEqual(["main:", "main:apps", "main:apps/api"]);
  });

  it("opens the folders of the file in its address", async () => {
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    const tree = screen.getByRole("tree");
    await expect
      .element(tree.getByRole("treeitem", { name: "app.module.ts" }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(tree.getByRole("treeitem", { name: "apps", exact: true }))
      .toHaveAttribute("aria-expanded", "true");
    // Closed by the viewer, a folder of the open file stays closed.
    await tree.getByRole("treeitem", { name: "apps", exact: true }).click();
    await expect
      .element(tree.getByRole("treeitem", { name: "apps", exact: true }))
      .toHaveAttribute("aria-expanded", "false");
    await expect.element(tree.getByRole("treeitem", { name: "api" })).not.toBeInTheDocument();
  });

  it("moves in the tree with the keyboard", async () => {
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    const apps = tree.getByRole("treeitem", { name: "apps", exact: true });
    await expect.element(apps).toHaveAttribute("tabindex", "0");
    (apps.element() as HTMLElement).focus();

    await userEvent.keyboard("{ArrowRight}");
    await expect.element(apps).toHaveAttribute("aria-expanded", "true");
    // Once the folder is read, right goes into it.
    await expect.element(tree.getByRole("treeitem", { name: "api" })).toBeVisible();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(tree.getByRole("treeitem", { name: "api" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(tree.getByRole("treeitem", { name: "app.module.ts" })).toBeVisible();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(tree.getByRole("treeitem", { name: "app.module.ts" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(editorText).toContain("AppModule");

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(tree.getByRole("treeitem", { name: "api" })).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect
      .element(tree.getByRole("treeitem", { name: "api" }))
      .toHaveAttribute("aria-expanded", "false");
    await userEvent.keyboard("{End}");
    await expect.element(tree.getByRole("treeitem", { name: "huge.json" })).toHaveFocus();
    await userEvent.keyboard("{Home}");
    await expect.element(apps).toHaveFocus();
  });

  it("keeps a change in the page, marks the file, and puts it back", async () => {
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("// essai");

    await expect.poll(editorText).toContain("// essai");
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Modifié dans cette page" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("treeitem", { name: "app.module.ts, modifié dans cette page" }))
      .toBeVisible();

    // Another file and back: the change is still there.
    await screen.getByRole("treeitem", { name: "package.json" }).click();
    await expect.poll(editorText).toContain('"name": "boutique"');
    await expect.element(screen.getByText("JSON", { exact: true })).toBeVisible();
    await screen.getByRole("treeitem", { name: /^app\.module\.ts/ }).click();
    await expect.poll(editorText).toContain("// essai");

    await screen.getByRole("button", { name: "Rétablir" }).click();
    await expect.poll(editorText).not.toContain("// essai");
    await expect
      .element(screen.getByRole("treeitem", { name: "app.module.ts" }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByText("Modifié dans cette page", { exact: false }))
      .not.toBeInTheDocument();
  });

  it("asks before leaving with changes, and stays when told", async () => {
    const screen = await renderApp(`${editor}?path=apps/api/app.module.ts`);
    await expect.poll(editorText).toContain("AppModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("// essai");
    await expect.poll(editorText).toContain("// essai");

    await screen.getByRole("link", { name: "Réglages du projet" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Quitter l'éditeur ?" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText(/^1 fichier modifié dans cette page/)).toBeVisible();
    await dialog.getByRole("button", { name: "Rester" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(screen.router.state.location.pathname).toBe(editor);

    await screen.getByRole("link", { name: "Réglages du projet" }).click();
    await screen
      .getByRole("alertdialog")
      .getByRole("button", { name: "Quitter sans les garder" })
      .click();
    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/settings");
  });

  it("opens a file a tool writes read only", async () => {
    const screen = await renderApp(`${editor}?path=pnpm-lock.yaml`);
    await expect.poll(editorText).toContain("lockfileVersion");
    await expect
      .element(screen.getByText("Lecture seule : ce fichier est écrit par pnpm."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("treeitem", { name: "pnpm-lock.yaml, lecture seule" }))
      .toBeVisible();
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("changed");
    expect(editorText()).not.toContain("changed");
    await expect.element(screen.getByRole("button", { name: "Rétablir" })).not.toBeInTheDocument();
  });

  it("says a binary file does not open", async () => {
    const screen = await renderApp(`${editor}?path=logo.png`);
    await expect
      .element(screen.getByText("Fichier binaire (2 ko) : il ne s'ouvre pas dans l'éditeur."))
      .toBeVisible();
  });

  it("says a file is too large for the editor", async () => {
    const screen = await renderApp(`${editor}?path=huge.json`);
    await expect
      .element(screen.getByText("Ce fichier est trop gros pour l'éditeur : plus de 2 Mo."))
      .toBeVisible();
  });

  it("says a file is not on the branch", async () => {
    const screen = await renderApp(`${editor}?path=apps/api/missing.ts`);
    await expect
      .element(screen.getByText("Ce fichier n'existe pas sur la branche main, ou plus."))
      .toBeVisible();
  });

  it("reads another branch", async () => {
    asked.length = 0;
    const screen = await renderApp(editor);
    await expect.element(screen.getByRole("treeitem", { name: "package.json" })).toBeVisible();
    await screen.getByRole("combobox", { name: "Branche" }).selectOptions("feature/notify");

    await expect
      .element(screen.getByRole("tree", { name: "Fichiers de la branche feature/notify" }))
      .toBeVisible();
    expect(screen.router.state.location.search).toEqual({ branch: "feature/notify" });
    await expect.poll(() => asked).toContain("feature/notify:");
  });

  it("says a branch that is gone, and the way back", async () => {
    const screen = await renderApp(`${editor}?branch=old`);
    await expect
      .element(screen.getByRole("heading", { name: "Branche introuvable" }))
      .toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Ouvrir main" })).toBeVisible();
  });

  it("sends a project without a repository to its settings", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({ createdAt: null, remote: null, fetchedAt: null, workspace: null }),
      ),
    );
    const screen = await renderApp(editor);
    await expect
      .element(screen.getByRole("link", { name: "Créer le dépôt" }))
      .toHaveAttribute("href", "/projects/boutique/settings#depot");
  });

  it("says the executor does not answer", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({ ...repository, workspace: null }),
      ),
    );
    const screen = await renderApp(editor);
    await expect
      .element(
        screen.getByText(
          "Le serveur d'exécution ne répond pas : les fichiers ne se lisent pas pour l'instant.",
        ),
      )
      .toBeVisible();
  });

  it("asks for a wider screen", async () => {
    await browser.viewport(900, 800);
    onTestFinished(() => browser.viewport(1280, 800));
    const screen = await renderApp(editor);
    await expect.element(screen.getByText(/À faire sur un écran plus large/)).toBeVisible();
    await expect.element(screen.getByRole("tree")).not.toBeInTheDocument();
  });
});
