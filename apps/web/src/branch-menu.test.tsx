// The branch of the editor and its menu (mockup F-branches, lot 6 of the big test): the branch
// worked on, the others in folders by their « / », the branches of the environments with their
// names and their protection; a branch chosen, searched, or created from another.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Project, Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";

const [local] = project.environments;
/** Local runs dev; Staging and Production run their branches, protected. */
const withEnvironments: Project = {
  ...project,
  environments: [
    { ...local!, branch: "dev" },
    {
      ...local!,
      id: "0198f0b2-0000-7000-8000-0000000000b1",
      slug: "staging",
      name: "Staging",
      branch: "staging",
      protected: true,
    },
    {
      ...local!,
      id: "0198f0b2-0000-7000-8000-0000000000b2",
      slug: "production",
      name: "Production",
      branch: "main",
      protected: true,
    },
  ],
};

const START = [
  "dev",
  "feature/invoices-pdf",
  "feature/notify",
  "fix/a",
  "fix/b",
  "main",
  "release",
  "staging",
];
/** The branches the fake API holds: a branch created goes in. */
let branches = [...START];
/** What « Créer la branche » sent. */
const created: unknown[] = [];

const repository = (): Repository => ({
  ...linkedRepository,
  workspace: {
    defaultBranch: "dev",
    branches: branches.map((name) => ({ name, head: HEAD })),
  },
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [withEnvironments] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository())),
  http.post("*/projects/:projectId/repository/branches", async ({ request }) => {
    const body = (await request.json()) as { name: string; from: string };
    created.push(body);
    if (body.name === "taken") {
      return HttpResponse.json(
        { statusCode: 409, problem: "branch_exists", message: "The branch exists" },
        { status: 409 },
      );
    }
    branches = [...branches, body.name];
    return HttpResponse.json({ name: body.name, head: HEAD, pushed: true }, { status: 201 });
  }),
  http.get("*/projects/:projectId/repository/drafts", ({ request }) =>
    HttpResponse.json({
      branch: new URL(request.url).searchParams.get("branch"),
      head: HEAD,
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
);

const editor = "/projects/boutique/editor";

type Screen = Awaited<ReturnType<typeof renderApp>>;

async function openMenu(screen: Screen, branch: string) {
  await screen.getByRole("button", { name: `Branche : ${branch}` }).click();
  const list = screen.getByRole("listbox", { name: "Branches" });
  await expect.element(list).toBeVisible();
  return list;
}

const names = (list: ReturnType<Screen["getByRole"]>) =>
  list
    .getByRole("option")
    .elements()
    .map((option) => option.getAttribute("aria-label") ?? option.textContent);

function reset() {
  branches = [...START];
  created.length = 0;
  worker.resetHandlers();
}

describe("the branch menu of the editor", () => {
  it("shows the branch worked on, the others in folders by their « / », and the environments' branches with their environments and their protection", async () => {
    reset();
    const screen = await renderApp(`${editor}?branch=feature/notify`);
    const list = await openMenu(screen, "feature/notify");
    await expect
      .element(screen.getByRole("combobox", { name: "Chercher une branche" }))
      .toHaveFocus();

    expect(names(list)).toEqual([
      "feature/notify, branche de travail",
      "Dossier feature/",
      "feature/invoices-pdf",
      "feature/notify, branche de travail",
      "Dossier fix/, 2 branches",
      "release",
      "dev, par défaut, Local",
      "staging, Staging, protégée : elle s'ouvre en lecture seule",
      "main, Production, protégée : elle s'ouvre en lecture seule",
      "Créer une branche depuis…",
    ]);
    // The folder of the branch worked on is open, the others closed; a click opens one.
    await expect
      .element(list.getByRole("option", { name: "Dossier feature/" }))
      .toHaveAttribute("aria-expanded", "true");
    await list.getByRole("option", { name: "Dossier fix/, 2 branches" }).click();
    await expect.element(list.getByRole("option", { name: "fix/b" })).toBeVisible();
    await expect
      .element(list.getByRole("option", { name: "Dossier fix/" }))
      .toHaveAttribute("aria-expanded", "true");
  });

  it("opens a branch chosen with a click, or with the keys after a search", async () => {
    reset();
    const screen = await renderApp(editor);
    let list = await openMenu(screen, "dev");
    await list.getByRole("option", { name: "release" }).click();
    await expect
      .element(screen.getByRole("tree", { name: "Fichiers de la branche release" }))
      .toBeVisible();
    expect(screen.router.state.location.search).toEqual({ branch: "release" });
    await expect.element(list).not.toBeInTheDocument();

    list = await openMenu(screen, "release");
    await userEvent.keyboard("zzz");
    await expect.element(screen.getByText("Aucune branche ne répond à « zzz ».")).toBeVisible();
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}inv");
    expect(names(list)).toEqual(["feature/invoices-pdf", "Créer une branche depuis…"]);
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("tree", { name: "Fichiers de la branche feature/invoices-pdf" }))
      .toBeVisible();
    // Down goes past the first, then round from the last to the first.
    list = await openMenu(screen, "feature/invoices-pdf");
    await userEvent.keyboard("main{ArrowDown}{ArrowDown}{Enter}");
    await expect
      .element(screen.getByRole("tree", { name: "Fichiers de la branche main" }))
      .toBeVisible();
    await expect.element(screen.getByText(/Lecture seule : branche protégée/)).toBeVisible();
  });

  it("creates a branch from the default one, and goes on it", async () => {
    reset();
    const screen = await renderApp(`${editor}?branch=feature/notify`);
    const list = await openMenu(screen, "feature/notify");
    await list.getByRole("option", { name: "Créer une branche depuis…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Créer une branche" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByRole("combobox", { name: "Partir de" })).toHaveValue("dev");
    await expect
      .element(dialog.getByRole("textbox", { name: "Nom" }))
      .toHaveAccessibleDescription("Les « / » rangent la branche en dossiers.");
    await expect
      .element(dialog.getByRole("switch", { name: "Passer sur cette branche" }))
      .toBeChecked();

    await dialog.getByRole("textbox", { name: "Nom" }).fill("feature/receipts");
    await dialog.getByRole("button", { name: "Créer la branche" }).click();

    await expect
      .element(screen.getByRole("tree", { name: "Fichiers de la branche feature/receipts" }))
      .toBeVisible();
    expect(created).toEqual([{ name: "feature/receipts", from: "dev" }]);
    await expect.element(dialog).not.toBeInTheDocument();
    // Read again, the repository has it: in its folder.
    const again = await openMenu(screen, "feature/receipts");
    await expect
      .element(again.getByRole("option", { name: "feature/receipts, branche de travail" }).nth(1))
      .toBeVisible();
  });

  // A project the tool made has the code it started with on its default branch: a branch made from
  // there lacked all the work (test of 2026-12-15, K28).
  it("starts from the branch of Dev when the default one is another's (K28)", async () => {
    reset();
    const [local] = withEnvironments.environments;
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...withEnvironments,
            environments: [
              ...withEnvironments.environments,
              { ...local!, id: "0198f0b2-0000-7000-8000-0000000000b3", slug: "dev", name: "Dev" },
            ],
          },
        ],
      }),
      http.get("*/projects/:projectId/repository", () => {
        const read = repository();
        return HttpResponse.json({
          ...read,
          workspace: { ...read.workspace!, defaultBranch: "main" },
        });
      }),
    );
    const screen = await renderApp(`${editor}?branch=feature/notify`);
    const list = await openMenu(screen, "feature/notify");
    await list.getByRole("option", { name: "Créer une branche depuis…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Créer une branche" });
    await expect.element(dialog.getByRole("combobox", { name: "Partir de" })).toHaveValue("dev");
  });

  it("stays on the branch when asked, from the branch chosen to start from", async () => {
    reset();
    const screen = await renderApp(`${editor}?branch=feature/notify`);
    const list = await openMenu(screen, "feature/notify");
    await list.getByRole("option", { name: "Créer une branche depuis…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Créer une branche" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("hotfix");
    await dialog.getByRole("combobox", { name: "Partir de" }).selectOptions("main");
    await dialog.getByRole("switch", { name: "Passer sur cette branche" }).click();
    await dialog.getByRole("button", { name: "Créer la branche" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(created).toEqual([{ name: "hotfix", from: "main" }]);
    expect(screen.router.state.location.search).toEqual({ branch: "feature/notify" });
    const again = await openMenu(screen, "feature/notify");
    await expect.element(again.getByRole("option", { name: "hotfix" })).toBeVisible();
  });

  it("says why a branch is not created, before sending it or after, and keeps what was typed", async () => {
    reset();
    const screen = await renderApp(editor);
    const list = await openMenu(screen, "dev");
    await list.getByRole("option", { name: "Créer une branche depuis…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Créer une branche" });
    const name = dialog.getByRole("textbox", { name: "Nom" });
    const create = dialog.getByRole("button", { name: "Créer la branche" });

    await name.fill("mauvais nom");
    await create.click();
    await expect
      .element(name)
      .toHaveAccessibleDescription("Lettres sans accent, chiffres, « . », « _ », « - » et « / »");
    await expect.element(name).toHaveAttribute("aria-invalid", "true");

    await name.fill("release");
    await create.click();
    await expect.element(name).toHaveAccessibleDescription("Cette branche existe déjà.");
    expect(created).toEqual([]);

    // The repository the page read did not have it: the API says it.
    await name.fill("taken");
    await create.click();
    await expect.element(dialog.getByText("Cette branche existe déjà.")).toBeVisible();
    expect(created).toEqual([{ name: "taken", from: "dev" }]);
    await expect.element(name).toHaveValue("taken");
    expect(screen.router.state.location.search).toEqual({});
  });
});
