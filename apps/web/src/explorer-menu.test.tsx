// The menu of a right click in the explorer (F-deplacer): a new workflow or a new file in the
// folder of the row, its path copied. A new file is named in a field of the tree, under its
// folder: Enter creates it as a draft, empty, and opens it; Escape gives it up.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const SOON = { timeout: 5000 };

const ORDER = "apps/api/src/billing/label-order.ts";

const folder = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "folder" as const,
  size: null,
});
const file = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "file" as const,
  size: 12,
});
const trees: Record<string, ReturnType<typeof folder | typeof file>[]> = {
  "": [folder("apps"), file("README.md")],
  apps: [folder("apps/api")],
  "apps/api": [folder("apps/api/src")],
  "apps/api/src": [folder("apps/api/src/billing"), file("apps/api/src/app.module.ts")],
  "apps/api/src/billing": [folder("apps/api/src/billing/pdf"), file(ORDER)],
  "apps/api/src/billing/pdf": [],
};

interface Saved {
  content: string | null;
  base: string;
  baseSha: string | null;
}
/** The drafts of the branch, as the API keeps them. */
const drafts = new Map<string, Saved>();
/** The bodies of the drafts saved together. */
const batches: { path: string; content: string; base: string; baseSha: string | null }[][] = [];
/** The batch is refused as the API refuses a file that is there already. */
let fileExists = false;

const draftBody = (path: string, draft: Saved) => ({
  branch: "main",
  path,
  ...draft,
  updatedAt: "2026-12-07T10:00:00.000Z",
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", ({ request }) =>
    HttpResponse.json({
      branch: new URL(request.url).searchParams.get("branch"),
      head: HEAD,
      drafts: [...drafts].map(([path, draft]) => ({
        path,
        kind: draft.baseSha === null ? "added" : "modified",
        base: draft.base,
        baseSha: draft.baseSha,
        updatedAt: "2026-12-07T10:00:00.000Z",
        stale: false,
        conflicted: false,
      })),
    }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const draft = drafts.get(path);
    return draft === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json(draftBody(path, draft));
  }),
  http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
    const body = (await request.json()) as { drafts: (typeof batches)[number] };
    batches.push(body.drafts);
    if (fileExists) {
      return HttpResponse.json(
        { statusCode: 409, problem: "file_exists", message: "It is on main already" },
        { status: 409 },
      );
    }
    for (const draft of body.drafts) drafts.set(draft.path, draft);
    return HttpResponse.json({
      drafts: body.drafts.map((draft) => draftBody(draft.path, draft)),
    });
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({ branch: "main", head: HEAD, truncated: false, elements: [], problems: [] }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    return HttpResponse.json({ branch: "main", path, entries: trees[path] ?? [] });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const entry = Object.values(trees)
      .flat()
      .find((candidate) => candidate.path === path && candidate.type === "file");
    return entry === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json({
          branch: "main",
          path,
          sha: SHA,
          commit: HEAD,
          size: 12,
          encoding: "utf-8",
          content: "export {};\n",
        });
  }),
);

beforeEach(() => {
  drafts.clear();
  batches.length = 0;
  fileExists = false;
});

const editor = "/projects/boutique/editor";

type Screen = Awaited<ReturnType<typeof renderApp>>;

/** A right click on an element, in its middle, as the pointer makes it. */
function rightClick(element: Element) {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: box.left + box.width / 2,
      clientY: box.top + box.height / 2,
    }),
  );
}

/** Opens the folders down to `billing`, and the menu of a row of the tree, by its name. */
async function menuOf(screen: Screen, name: string) {
  const tree = screen.getByRole("tree");
  // `apps` is open from the start.
  for (const step of ["api", "src", "billing"]) {
    const row = tree.getByRole("treeitem", { name: step, exact: true });
    await expect.element(row, SOON).toBeVisible();
    if (row.element().getAttribute("aria-expanded") === "false") await row.click();
  }
  const row = tree.getByRole("treeitem", { name, exact: true });
  await expect.element(row, SOON).toBeVisible();
  rightClick(row.element());
  const menu = screen.getByRole("menu", { name: `Actions sur ${name}` });
  await expect.element(menu).toBeVisible();
  return menu;
}

describe("the menu of the explorer", () => {
  it("names a new file in the folder clicked, creates it empty as a draft, and opens it", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    await expect
      .poll(() =>
        [...menu.element().querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
      )
      .toEqual(["Nouveau workflow…", "Nouveau fichier", "Copier le chemin"]);
    await menu.getByRole("menuitem", { name: "Nouveau fichier" }).click();

    // A field under the folder, the first of its rows, with the focus.
    const field = screen.getByRole("textbox", {
      name: "Nom du nouveau fichier dans apps/api/src/billing",
    });
    await expect.element(field).toHaveFocus();
    await expect.element(screen.getByText("Entrée pour créer · Échap pour annuler")).toBeVisible();
    const tree = screen.getByRole("tree").element();
    const billing = tree.querySelector('[data-path="apps/api/src/billing"]')!;
    expect(billing.nextElementSibling!.contains(field.element())).toBe(true);

    await userEvent.keyboard("invoice-pdf.ts{Enter}");

    // It opens, added in the tree, its row with the focus the field had.
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "invoice-pdf.ts" }), SOON)
      .toBeVisible();
    const created = screen.getByRole("treeitem", { name: "invoice-pdf.ts, ajouté" });
    await expect.element(created).toHaveFocus();
    expect(field.query()).toBeNull();
    expect(batches).toEqual([
      [{ path: "apps/api/src/billing/invoice-pdf.ts", content: "", base: HEAD, baseSha: null }],
    ]);
  });

  it("puts the new file in the folder of a file, or at the root under the rows", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Nouveau fichier" }).click();
    await expect
      .element(
        screen.getByRole("textbox", { name: "Nom du nouveau fichier dans apps/api/src/billing" }),
      )
      .toHaveFocus();
    await userEvent.keyboard("{Escape}");

    // Under the rows: the root of the branch, which has no path to copy.
    // At the foot of the pane, far under the last row: the pointer is on the tree there.
    const tree = screen.getByRole("tree").element();
    const pane = tree.parentElement!.getBoundingClientRect();
    const rows = [...tree.querySelectorAll('[role="treeitem"]')];
    const x = pane.left + 20;
    const y = pane.bottom - 8;
    expect(y).toBeGreaterThan(rows.at(-1)!.getBoundingClientRect().bottom + 100);
    const under = document.elementFromPoint(x, y)!;
    expect(under).toBe(tree);
    under.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: x,
        clientY: y,
      }),
    );
    const root = screen.getByRole("menu", { name: "Actions sur la racine de la branche" });
    await expect.element(root).toBeVisible();
    await expect
      .element(root.getByRole("menuitem", { name: "Copier le chemin" }))
      .toHaveAttribute("aria-disabled", "true");
    await root.getByRole("menuitem", { name: "Nouveau fichier" }).click();
    await expect
      .element(
        screen.getByRole("textbox", {
          name: "Nom du nouveau fichier dans la racine de la branche",
        }),
      )
      .toHaveFocus();
    await userEvent.keyboard("CHANGELOG.md{Enter}");
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "CHANGELOG.md" }), SOON)
      .toBeVisible();
    expect(batches.map((batch) => batch[0]!.path)).toEqual(["CHANGELOG.md"]);
  });

  it("says a name its folder has, or one the repository refuses, and creates nothing", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    await menu.getByRole("menuitem", { name: "Nouveau fichier" }).click();
    const field = screen.getByRole("textbox", {
      name: "Nom du nouveau fichier dans apps/api/src/billing",
    });
    await expect.element(field).toHaveFocus();

    const refused =
      "Ce nom ne convient pas : ni « \\ », ni « / » au début ou à la fin, ni « . », « .. » ou « .git » entre deux « / ».";
    for (const [name, said] of [
      ["label-order.ts", "Un fichier porte déjà ce nom."],
      ["pdf", "Un dossier porte déjà ce nom."],
      ["label-order.ts/notes.md", "Un fichier porte déjà le nom label-order.ts."],
      ["../escape.ts", refused],
      ["drafts/", refused],
      // As Windows writes a path.
      ["a\\b.ts", refused],
    ] as const) {
      await field.fill(name);
      // Said under the field, and as its description.
      await expect.element(field).toHaveAttribute("aria-invalid", "true");
      await expect.element(field).toHaveAccessibleDescription(said);
      await userEvent.keyboard("{Enter}");
    }
    // In a folder there already, a name is free.
    await field.fill("pdf/invoice.ts");
    await expect.element(field).not.toHaveAttribute("aria-invalid");
    await expect
      .element(field)
      .toHaveAccessibleDescription("Entrée pour créer · Échap pour annuler");
    expect(batches).toEqual([]);
  });

  it("gives the field up with Escape, the focus back on its folder, or when left empty", async () => {
    const screen = await renderApp(editor);
    let menu = await menuOf(screen, "billing");
    await menu.getByRole("menuitem", { name: "Nouveau fichier" }).click();
    const field = screen.getByRole("textbox", {
      name: "Nom du nouveau fichier dans apps/api/src/billing",
    });
    await expect.element(field).toHaveFocus();
    // Its keys are its own: the arrows move its caret, never the focus in the tree.
    await userEvent.keyboard("notes{ArrowLeft}{Home}{ArrowDown}");
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("treeitem", { name: "billing", exact: true }))
      .toHaveFocus();

    menu = await menuOf(screen, "billing");
    await menu.getByRole("menuitem", { name: "Nouveau fichier" }).click();
    await expect.element(field).toHaveFocus();
    await screen.getByRole("treeitem", { name: "app.module.ts", exact: true }).click();
    await expect.element(field).not.toBeInTheDocument();
    expect(batches).toEqual([]);
  });

  it("keeps the name and says why when the API refuses it, to change and try again", async () => {
    fileExists = true;
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    await menu.getByRole("menuitem", { name: "Nouveau fichier" }).click();
    const field = screen.getByRole("textbox", {
      name: "Nom du nouveau fichier dans apps/api/src/billing",
    });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("invoice-pdf.ts{Enter}");
    await expect
      .element(
        screen.getByText(
          "Rien n'est créé : Ce fichier existe déjà sur la branche, ou en brouillon.",
        ),
        SOON,
      )
      .toBeVisible();
    await expect.element(field).toHaveValue("invoice-pdf.ts");
    await expect.element(field).toHaveAttribute("aria-invalid", "true");

    fileExists = false;
    await field.fill("invoice.ts");
    await expect.element(field).not.toHaveAttribute("aria-invalid");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "invoice.ts" }), SOON)
      .toBeVisible();
    expect(batches.map((batch) => batch[0]!.path)).toEqual([
      "apps/api/src/billing/invoice-pdf.ts",
      "apps/api/src/billing/invoice.ts",
    ]);
  });

  it("opens the dialog of a new workflow in the folder clicked", async () => {
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "pdf");
    await menu.getByRole("menuitem", { name: "Nouveau workflow…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await expect.element(dialog.getByText("apps/api/src/billing/pdf/")).toBeVisible();
    await expect.element(dialog.getByRole("textbox", { name: "Nom" })).toHaveFocus();
  });

  it("copies the path of a row, said in the live region", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "label-order.ts");
    await menu.getByRole("menuitem", { name: "Copier le chemin" }).click();
    expect(writeText).toHaveBeenCalledWith(ORDER);
    const region = document.querySelector('[role="status"][aria-live="polite"]')!;
    await expect.poll(() => region.textContent).toBe("Chemin copié");
  });

  it("creates nothing on a protected branch, where it still copies a path", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await renderApp(editor);
    const menu = await menuOf(screen, "billing");
    for (const name of ["Nouveau workflow…", "Nouveau fichier"]) {
      await expect
        .element(menu.getByRole("menuitem", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
    await expect
      .element(menu.getByRole("menuitem", { name: "Copier le chemin" }))
      .not.toHaveAttribute("aria-disabled");
  });
});
