import "./styles.css";
import { EditorView } from "@codemirror/view";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type {
  Repository,
  RepositorySearch,
  RepositorySearchResult,
} from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);

const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};

const README = "# Boutique\n\nLe total des commandes.\nUne autre ligne.\n";

/** Lines of two files, as the executor finds « total »: a draft, then a file of the branch. */
const FOUND: RepositorySearchResult = {
  branch: "main",
  head: HEAD,
  files: [
    {
      path: "README.md",
      draft: false,
      lines: [
        { line: 3, text: "Le total des commandes.", offset: 0, ranges: [{ from: 3, to: 8 }] },
      ],
    },
    {
      path: "apps/api/orders.service.ts",
      draft: true,
      lines: [
        { line: 3, text: "  const total = sum(lines);", offset: 0, ranges: [{ from: 8, to: 13 }] },
        {
          line: 7,
          text: "  return total + total;",
          offset: 0,
          ranges: [
            { from: 9, to: 14 },
            { from: 17, to: 22 },
          ],
        },
      ],
    },
  ],
  total: 3,
  truncated: false,
  partial: false,
  timedOut: false,
};

/** What the search was asked, in order. */
const searches: RepositorySearch[] = [];
/** The time of the draft of README.md, once it is saved. */
let savedAt: string | undefined;

beforeEach(() => {
  searches.length = 0;
  savedAt = undefined;
});

/** The answer of the executor to a query: what it finds, or why it stops. */
function answerTo(query: string) {
  const empty = { ...FOUND, files: [], total: 0 };
  switch (query) {
    case "beaucoup":
      return HttpResponse.json({ ...FOUND, truncated: true, partial: true });
    case "lent":
      return HttpResponse.json({ ...empty, timedOut: true });
    case "rien":
      return HttpResponse.json(empty);
    case "panne":
      return HttpResponse.json(
        { statusCode: 503, problem: "executor_unavailable", message: "Down" },
        { status: 503 },
      );
    default:
      return HttpResponse.json(FOUND);
  }
}

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      drafts: savedAt
        ? [
            {
              path: "README.md",
              kind: "modified",
              base: HEAD,
              baseSha: SHA,
              updatedAt: savedAt,
              stale: false,
              conflicted: false,
            },
          ]
        : [],
    }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", () =>
    HttpResponse.json(
      { statusCode: 404, problem: "not_found", message: "No draft" },
      { status: 404 },
    ),
  ),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string | null };
    savedAt = new Date().toISOString();
    return HttpResponse.json({
      branch: "main",
      ...body,
      base: HEAD,
      baseSha: SHA,
      updatedAt: savedAt,
    });
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({ branch: "main", head: HEAD, elements: [], problems: [], truncated: false }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json({
      branch: url.searchParams.get("branch"),
      path: url.searchParams.get("path") ?? "",
      entries: [{ name: "README.md", path: "README.md", type: "file", size: README.length }],
    });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json({
      branch: url.searchParams.get("branch"),
      path: url.searchParams.get("path"),
      sha: SHA,
      commit: HEAD,
      size: README.length,
      encoding: "utf-8",
      content: README,
    });
  }),
  http.post("*/projects/:projectId/repository/search", async ({ request }) => {
    const body = (await request.json()) as RepositorySearch;
    searches.push(body);
    return answerTo(body.query);
  }),
);

const editor = "/projects/boutique/editor";

const searchKeys = () => userEvent.keyboard("{Control>}{Shift>}F{/Shift}{/Control}");
const field = (screen: Awaited<ReturnType<typeof renderApp>>) =>
  screen.getByRole("searchbox", { name: "Chercher dans les fichiers" });

/** The code open, once CodeMirror shows it. */
async function code() {
  await expect.poll(() => document.querySelector(".cm-editor")).not.toBeNull();
  return EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
}

describe("the search in the files of a branch", () => {
  it("opens with Ctrl Maj F, finds a text once typed, and opens a line at its match", async () => {
    const screen = await renderApp(editor);
    await expect.element(screen.getByRole("treeitem", { name: "README.md" })).toBeVisible();

    await searchKeys();
    await expect
      .element(screen.getByRole("tab", { name: "Rechercher" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(field(screen)).toHaveFocus();
    await userEvent.keyboard("total");

    await expect.element(screen.getByText("4 résultats dans 2 fichiers")).toBeVisible();
    // One search for the word typed, not one a letter; the options off.
    expect(searches).toEqual([
      { branch: "main", query: "total", caseSensitive: false, wholeWord: false, regex: false },
    ]);
    const results = screen.getByRole("list", { name: "Lignes trouvées" });
    const service = results.getByRole("button", { name: /orders\.service\.ts/ });
    await expect.element(service).toHaveAttribute("aria-expanded", "true");
    expect(service.element().textContent).toBe("orders.service.tsapps/apibrouillon2");
    // Each match marked, the indent of a line left out.
    expect([...results.element().querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(
      ["total", "total", "total", "total"],
    );
    await expect
      .element(results.getByRole("button", { name: /^3\s*const total = sum\(lines\);$/ }))
      .toBeVisible();

    // A file folds away, and opens again.
    await service.click();
    await expect.element(service).toHaveAttribute("aria-expanded", "false");
    await expect
      .element(results.getByRole("button", { name: /return total \+ total/ }))
      .not.toBeInTheDocument();
    await service.click();

    await results.getByRole("button", { name: /Le total des commandes/ }).click();
    await expect
      .poll(() => screen.router.state.location.search)
      .toMatchObject({ path: "README.md", line: 3, column: 4 });
    await expect.element(screen.getByText("Ln 3, Col 4")).toBeVisible();
    // The search stays as it was, beside the file.
    await expect.element(field(screen)).toHaveValue("total");
    await expect.element(screen.getByText("4 résultats dans 2 fichiers")).toBeVisible();
  });

  it("turns its options on with their buttons or Alt and a letter, and checks a regular expression before sending it", async () => {
    const screen = await renderApp(editor);
    await expect.element(screen.getByRole("treeitem", { name: "README.md" })).toBeVisible();
    await searchKeys();

    const caseButton = screen.getByRole("button", { name: "Respecter la casse" });
    await expect.element(caseButton).toHaveAttribute("aria-pressed", "false");
    await expect.element(caseButton).toHaveAttribute("title", "Respecter la casse (Alt C)");
    await caseButton.click();
    await expect.element(caseButton).toHaveAttribute("aria-pressed", "true");

    await field(screen).click();
    await userEvent.keyboard("{Alt>}w{/Alt}");
    await expect
      .element(screen.getByRole("button", { name: "Mot entier" }))
      .toHaveAttribute("aria-pressed", "true");
    // The letter of the option is not typed.
    await expect.element(field(screen)).toHaveValue("");
    await userEvent.keyboard("Total");
    await expect
      .poll(() => searches.at(-1))
      .toEqual({
        branch: "main",
        query: "Total",
        caseSensitive: true,
        wholeWord: true,
        regex: false,
      });

    // An option changed searches again at once.
    await userEvent.keyboard("{Alt>}r{/Alt}");
    await expect
      .element(screen.getByRole("button", { name: "Expression régulière" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => searches.at(-1)?.regex).toBe(true);

    const before = searches.length;
    await userEvent.keyboard("(");
    await expect
      .element(screen.getByText(/^Cette expression régulière ne se lit pas : /))
      .toBeVisible();
    await expect.element(field(screen)).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(screen.getByRole("list", { name: "Lignes trouvées" }))
      .not.toBeInTheDocument();
    expect(searches).toHaveLength(before);
  });

  it("says what a search leaves out, when it stops, when it finds nothing and when it fails", async () => {
    const screen = await renderApp(editor);
    await expect.element(screen.getByRole("treeitem", { name: "README.md" })).toBeVisible();
    await searchKeys();

    await field(screen).fill("beaucoup");
    await expect
      .element(
        screen.getByText(
          "La recherche s'arrête à 2 000 lignes : précisez-la pour voir les suivantes.",
        ),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Des fichiers n'ont pas été lus : plus de 1 Mio chacun, ou au-delà de 5 000 fichiers.",
        ),
      )
      .toBeVisible();

    await field(screen).fill("lent");
    await expect
      .element(
        screen.getByText(
          "La recherche a pris plus de 5 secondes : elle s'est arrêtée. Précisez-la.",
        ),
      )
      .toBeVisible();

    await field(screen).fill("rien");
    await expect.element(screen.getByText("Aucun résultat.")).toBeVisible();

    await field(screen).fill("panne");
    await expect
      .element(
        screen.getByText(
          "La recherche a échoué. Le serveur d'exécution ne répond pas : réessayez dans un instant.",
        ),
      )
      .toBeVisible();

    await field(screen).fill("");
    await expect
      .element(
        screen.getByText("Cherchez un texte dans les fichiers de la branche, brouillons compris."),
      )
      .toBeVisible();
  });

  it("searches the text selected in the code, if it is one line", async () => {
    const screen = await renderApp(`${editor}?path=README.md`);
    const view = await code();
    const at = README.indexOf("total");
    view.dispatch({ selection: { anchor: at, head: at + "total".length } });
    view.focus();

    await searchKeys();
    await expect.element(field(screen)).toHaveValue("total");
    await expect.element(field(screen)).toHaveFocus();
    await expect.poll(() => searches.map((search) => search.query)).toEqual(["total"]);

    // Two lines are no search: the field keeps its text.
    view.dispatch({ selection: { anchor: 0, head: README.indexOf("Une") } });
    view.focus();
    await searchKeys();
    await expect.element(field(screen)).toHaveFocus();
    await expect.element(field(screen)).toHaveValue("total");
  });

  it("goes back to the files with Ctrl Maj E, the focus on the tree", async () => {
    const screen = await renderApp(editor);
    await expect.element(screen.getByRole("treeitem", { name: "README.md" })).toBeVisible();
    await searchKeys();
    await expect.element(field(screen)).toHaveFocus();

    await userEvent.keyboard("{Control>}{Shift>}E{/Shift}{/Control}");
    await expect
      .element(screen.getByRole("tab", { name: "Fichiers" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByRole("treeitem", { name: "README.md" })).toHaveFocus();
    // The search is hidden, not gone: its text waits for the next Ctrl Maj F.
    const hidden = document.querySelector<HTMLInputElement>('input[type="search"]');
    expect(hidden?.closest("[hidden]")).not.toBeNull();
  });

  it("searches again once a draft of the branch changes", async () => {
    const screen = await renderApp(`${editor}?path=README.md`);
    const view = await code();
    await searchKeys();
    await userEvent.keyboard("total");
    await expect.element(screen.getByText("4 résultats dans 2 fichiers")).toBeVisible();
    expect(searches).toHaveLength(1);

    view.dispatch({ changes: { from: README.length, insert: "Le total du jour.\n" } });
    await expect.poll(() => searches.length, { timeout: 5000 }).toBe(2);
    expect(searches[1]).toEqual(searches[0]);
  });
});
