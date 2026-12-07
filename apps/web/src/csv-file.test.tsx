// A CSV file in the editor (V3-fichier-ordinaire): the table of its rows, the first naming the
// columns, read only; its source a switch away, a choice that stays; the table reads what is typed.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { getPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const SOON = { timeout: 5000 };

const PRODUCTS = "packages/db/seed/products.csv";
const EMPTY = "packages/db/seed/empty.csv";
const LONG = "packages/db/seed/long.csv";
const PRICES = "packages/db/seed/prix.csv";

const files: Record<string, string> = {
  [PRODUCTS]: [
    "id,name,stock",
    "0190f3a2-7c1e-7b4d-9a51-3e8f0c2d4a11,T-shirt coton bio,42",
    '0190f3a2-7c1e-7d02-8e3a-51b6c9f20a37,"Sweat, à capuche",18',
    "0190f3a2-7c1e-7e9c-b4f1-0a6d2e8c7b55,Casquette brodée,0",
    "",
  ].join("\n"),
  [EMPTY]: "",
  [LONG]: ["n", ...Array.from({ length: 1200 }, (_, index) => String(index + 1)), ""].join("\n"),
  // A French spreadsheet: « ; » between the fields, « , » in the numbers.
  [PRICES]: "id;nom;prix\n1;Mug émaillé;12,50\n",
};

/** The drafts the fake API keeps, by path. */
const drafts = new Map<string, string>();

const draftBody = (path: string, content: string) => ({
  branch: "main",
  path,
  content,
  base: HEAD,
  baseSha: SHA,
  updatedAt: "2026-12-07T10:00:00.000Z",
});

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      drafts: [...drafts.keys()].map((path) => ({
        path,
        kind: "modified",
        base: HEAD,
        baseSha: SHA,
        updatedAt: "2026-12-07T10:00:00.000Z",
        stale: false,
        conflicted: false,
      })),
    }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = drafts.get(path);
    return content === undefined
      ? HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No draft" },
          { status: 404 },
        )
      : HttpResponse.json(draftBody(path, content));
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    drafts.set(body.path, body.content);
    return HttpResponse.json(draftBody(body.path, body.content));
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({ branch: "main", head: HEAD, truncated: false, elements: [], problems: [] }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    return HttpResponse.json({ branch: "main", path, entries: [] });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path];
    return content === undefined
      ? HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No file" },
          { status: 404 },
        )
      : HttpResponse.json({
          branch: "main",
          path,
          sha: SHA,
          commit: HEAD,
          size: content.length,
          encoding: "utf-8",
          content,
        });
  }),
);

beforeEach(() => {
  drafts.clear();
});

const editor = "/projects/boutique/editor";

type Screen = Awaited<ReturnType<typeof renderApp>>;

/** The text of each cell of a table, row by row, its header first. */
const cells = (screen: Screen, name: string) =>
  [...screen.getByRole("table", { name }).element().querySelectorAll("tr")].map((row) =>
    [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
  );

const statusBar = () => document.querySelector(".border-t.font-mono")?.textContent ?? "";

describe("a CSV file", () => {
  it("opens on the table of its rows, the first naming the columns, a number at the left of each", async () => {
    const screen = await renderApp(`${editor}?path=${PRODUCTS}`);
    const table = screen.getByRole("table", { name: "Lignes de products.csv" });
    await expect.element(table, SOON).toBeVisible();
    expect(cells(screen, "Lignes de products.csv")).toEqual([
      ["Ligne", "id", "name", "stock"],
      ["1", "0190f3a2-7c1e-7b4d-9a51-3e8f0c2d4a11", "T-shirt coton bio", "42"],
      ["2", "0190f3a2-7c1e-7d02-8e3a-51b6c9f20a37", "Sweat, à capuche", "18"],
      ["3", "0190f3a2-7c1e-7e9c-b4f1-0a6d2e8c7b55", "Casquette brodée", "0"],
    ]);
    await expect
      .element(
        screen.getByRole("group", { name: "Vue du CSV" }).getByRole("button", { name: "Tableau" }),
      )
      .toHaveAttribute("aria-pressed", "true");
    // Its rows counted, no caret to say.
    expect(statusBar()).toContain("CSV");
    expect(statusBar()).toContain("3 lignes");
    expect(statusBar()).not.toContain("Ln ");
  });

  it("reads the fields of a French spreadsheet, split by « ; »", async () => {
    const screen = await renderApp(`${editor}?path=${PRICES}`);
    await expect
      .element(screen.getByRole("table", { name: "Lignes de prix.csv" }), SOON)
      .toBeVisible();
    expect(cells(screen, "Lignes de prix.csv")).toEqual([
      ["Ligne", "id", "nom", "prix"],
      ["1", "1", "Mug émaillé", "12,50"],
    ]);
  });

  it("shows its source from the switch, a choice that stays for the next CSV", async () => {
    const screen = await renderApp(`${editor}?path=${PRODUCTS}`);
    const view = screen.getByRole("group", { name: "Vue du CSV" });
    await view.getByRole("button", { name: "Source" }).click();
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain("T-shirt coton bio,42");
    expect(screen.getByRole("table", { name: "Lignes de products.csv" }).query()).toBeNull();
    expect(statusBar()).toContain("Ln 1, Col 1");
    expect(getPreferences().csvView).toBe("source");
    await screen.unmount();

    // As a reload reads it.
    const again = await renderApp(`${editor}?path=${PRICES}`, { keepPreferences: true });
    await expect
      .element(
        again.getByRole("group", { name: "Vue du CSV" }).getByRole("button", { name: "Source" }),
        SOON,
      )
      .toHaveAttribute("aria-pressed", "true");
    expect(again.getByRole("table", { name: "Lignes de prix.csv" }).query()).toBeNull();
  });

  it("shows in its table what is typed in its source, saved as a draft", async () => {
    const screen = await renderApp(`${editor}?path=${PRODUCTS}`);
    const view = screen.getByRole("group", { name: "Vue du CSV" });
    await view.getByRole("button", { name: "Source" }).click();
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain("Casquette");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}0190f3a2-7c1f-75d0,Gourde inox,7");
    await expect.element(screen.getByText("Brouillon enregistré"), SOON).toBeVisible();
    expect(drafts.get(PRODUCTS)).toContain("Gourde inox,7");

    await view.getByRole("button", { name: "Tableau" }).click();
    await expect
      .poll(() => cells(screen, "Lignes de products.csv").at(-1))
      .toEqual(["4", "0190f3a2-7c1f-75d0", "Gourde inox", "7"]);
    expect(statusBar()).toContain("4 lignes");
  });

  it("says a CSV with nothing in it, and draws the first 1 000 rows of a long one", async () => {
    const empty = await renderApp(`${editor}?path=${EMPTY}`);
    await expect.element(empty.getByText("Ce fichier CSV est vide."), SOON).toBeVisible();
    await empty.unmount();

    const screen = await renderApp(`${editor}?path=${LONG}`);
    await expect
      .element(screen.getByRole("table", { name: "Lignes de long.csv" }), SOON)
      .toBeVisible();
    const rows = cells(screen, "Lignes de long.csv");
    expect(rows).toHaveLength(1001);
    expect(rows.at(-1)).toEqual(["1000", "1000"]);
    await expect
      .element(
        screen.getByText("Les 1 000 premières lignes sur 1 200 : la source les montre toutes."),
      )
      .toBeVisible();
    // « 1 200 », with the narrow space French puts in a number.
    expect(statusBar()).toContain("1\u202f200 lignes");
  });
});
