// The form of a table in the editor (gardening test of 2026-12-14, J3): its columns with their type
// in words, whether a row may leave them empty and what they take by default; a column made
// optional or required, taken off, added with the row of « Nouvelle table », or renamed by
// TypeScript with the code that reads it; a column constrained in its popover, as a field of an
// input is (J23). Its code is a switch away. TypeScript is a fake that renames the words of the
// texts it knows.
import "./styles.css";
import { HttpResponse, http, ws } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { page, userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { ROOT } from "#src/lib/language-server";
import { getPreferences, setPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const SOON = { timeout: 5000 };

const CHANTIERS = "packages/db/src/tables/chantiers.table.ts";
const CLIENTS = "packages/db/src/tables/clients.table.ts";
/** A table whose columns are constrained (J23), one rule of the code among its checks. */
const HEURES = "packages/db/src/tables/heures.table.ts";
/** Code that reads a column of chantiers. */
const REPORT = "apps/api/src/chantiers/report.ts";
const OPENING = "apps/api/src/chantiers/opening.ts";

const files: Record<string, string> = {
  [CHANTIERS]: `import { sql } from "drizzle-orm";
import { boolean, pgEnum, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { clientsTable } from "./clients.table";

export const chantiersStatutEnum = pgEnum("chantiers_statut", ["prévu", "fait"]);

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
  adresse: text(),
  urgent: boolean().notNull().default(false),
  statut: chantiersStatutEnum().notNull().default("prévu"),
  client_id: uuid().references(() => clientsTable.id),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`,
  [CLIENTS]: `import { sql } from "drizzle-orm";
import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const clientsTable = snakeCase.table("clients", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
});
`,
  [HEURES]: `import { sql } from "drizzle-orm";
import { check, date, numeric, snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const heuresTable = snakeCase.table(
  "heures",
  {
    id: uuid().primaryKey().default(sql\`uuidv7()\`),
    heures: numeric({ mode: "number" }).notNull(),
    code: text(),
    jour: date({ mode: "string" }),
    tags: text().array(),
  },
  (table) => [
    check("code_max_length", sql\`char_length(\${table.code}) <= 10\`),
    check("heures_bornees", sql\`\${table.heures} between 0 and 24\`),
  ],
);
`,
  [REPORT]: `import { chantiersTable } from "@repo/db";

export const label = (chantier: typeof chantiersTable.$inferSelect) => chantier.nom;
`,
  [OPENING]: `import { chantiersTable, db } from "@repo/db";

export const open = (nom: string) => db.insert(chantiersTable).values({ urgent: true, nom });
export const take = ({ nom }: typeof chantiersTable.$inferSelect) => nom;
export const copy = (lignes: { nom: string }[]) => db.insert(chantiersTable).values(lignes);
`,
};

const at = (line: number) => ({ from: line * 10, to: line * 10 + 5, line, endLine: line });
const index: ElementIndex = {
  branch: "main",
  head: HEAD,
  oldVersionColumns: [],
  truncated: false,
  problems: [],
  elements: [
    {
      kind: "table",
      path: CLIENTS,
      at: at(4),
      declaredAs: "clientsTable",
      name: "clients",
      columns: [{ name: "id", type: "uuid", at: at(5), filled: true }],
    },
    {
      kind: "table",
      path: CHANTIERS,
      at: at(8),
      declaredAs: "chantiersTable",
      name: "chantiers",
      columns: [{ name: "id", type: "uuid", at: at(9), filled: true }],
    },
  ],
};

type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type Message = { id?: number; method?: string; params?: Record<string, unknown> };

/** The places of a word, whole, in a text. */
function occurrences(text: string, word: string): Range[] {
  return text.split("\n").flatMap((line, number) =>
    [...line.matchAll(new RegExp(`\\b${word}\\b`, "g"))].map((match) => ({
      start: { line: number, character: match.index },
      end: { line: number, character: match.index + word.length },
    })),
  );
}

/** The word at a position of a text, and its range. */
function wordAt(text: string, { line, character }: Position) {
  const row = text.split("\n")[line] ?? "";
  for (const match of row.matchAll(/\w+/g)) {
    if (match.index <= character && character <= match.index + match[0].length) {
      return {
        word: match[0],
        range: {
          start: { line, character: match.index },
          end: { line, character: match.index + match[0].length },
        },
      };
    }
  }
  return undefined;
}

const opened = new Map<string, string>();
const textOf = (path: string) => opened.get(path) ?? drafts.get(path) ?? files[path] ?? "";
const uriOf = (path: string) => `${ROOT}${path}`;
/** TypeScript still starting: it does not answer `initialize`. */
let starting = false;
/** What the search of the branch was asked, the files it finds, and whether it stopped early. */
const searched: unknown[] = [];
let readers: string[] = [];
let cut = false;
/** The positions TypeScript was asked to rename at. */
const asked: Position[] = [];

/** TypeScript renames `nom` of chantiers in its file and in the code that reads it. */
const lsp = ws.link("ws://*/api/projects/:projectId/repository/lsp");
const server = lsp.addEventListener("connection", ({ client }) => {
  client.addEventListener("message", (event) => {
    const message = JSON.parse(typeof event.data === "string" ? event.data : "{}") as Message;
    const answer = (result: unknown) =>
      client.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    const params = message.params as {
      textDocument?: { uri: string; text?: string };
      position?: Position;
      contentChanges?: { text: string }[];
      newName?: string;
    };
    const path = params?.textDocument?.uri.slice(ROOT.length) ?? "";
    const word = params?.position && wordAt(textOf(path), params.position);
    switch (message.method) {
      case "initialize":
        if (!starting) answer({ capabilities: { renameProvider: true } });
        break;
      case "textDocument/didOpen":
        opened.set(path, params.textDocument!.text!);
        break;
      case "textDocument/didChange":
        opened.set(path, params.contentChanges!.at(-1)!.text);
        break;
      case "textDocument/didClose":
        opened.delete(path);
        break;
      case "textDocument/prepareRename":
        asked.push(params.position!);
        answer(word?.word === "nom" ? word.range : null);
        break;
      case "textDocument/rename":
        answer(
          word?.word === "nom"
            ? {
                changes: Object.fromEntries(
                  // As the real one: in the files open, and what it links to the column only.
                  [CHANTIERS, REPORT]
                    .filter((file) => opened.has(file))
                    .map((file) => [
                      uriOf(file),
                      occurrences(textOf(file), "nom").map((range) => ({
                        range,
                        newText: params.newName,
                      })),
                    ]),
                ),
              }
            : null,
        );
        break;
      case "textDocument/diagnostic":
        answer({ kind: "full", items: refusedIn(path) });
        break;
      default:
        if (message.id !== undefined) answer(null);
    }
  });
});

/** What TypeScript refuses in OPENING once `nom` is gone from chantiers, as it says it. */
function refusedIn(path: string) {
  if (path !== OPENING || !opened.has(OPENING) || / nom: text/.test(textOf(CHANTIERS))) return [];
  const lines = textOf(path).split("\n");
  const refuse = (line: number, word: string, code: number) => {
    const character = lines[line]!.lastIndexOf(word);
    return {
      range: { start: { line, character }, end: { line, character: character + word.length } },
      severity: 1,
      code,
    };
  };
  return [
    // A call with several forms, said at its first key.
    ...(lines[2]!.includes("true, nom }") ? [refuse(2, "urgent", 2769)] : []),
    ...(lines[3]!.includes("({ nom }") ? [refuse(3, "nom }", 2339)] : []).map((refused) => ({
      ...refused,
      range: {
        ...refused.range,
        end: { line: 3, character: refused.range.start.character + "nom".length },
      },
    })),
    // Lines of another type: nothing here names the column.
    refuse(4, "lignes", 2769),
  ];
}

/** The drafts the fake API keeps, and the texts the formatter was given after each edit. */
const drafts = new Map<string, string>();
/** The columns each save said were renamed. */
const renames: unknown[] = [];
const formats: string[] = [];
/** While set, the formatter answers once it settles: an edit still on its way. */
let held: Promise<void> | undefined;
let formatRequests = 0;

/** Holds the formatter's answers until the release it gives, or the end of the test. */
function holdFormat() {
  let release = () => {};
  held = new Promise((resolve) => {
    release = resolve;
  });
  onTestFinished(release);
  return () => {
    held = undefined;
    release();
  };
}

beforeEach(() => {
  opened.clear();
  drafts.clear();
  formats.length = 0;
  held = undefined;
  formatRequests = 0;
  asked.length = 0;
  searched.length = 0;
  renames.length = 0;
  readers = [CHANTIERS, REPORT, "docs/chantiers.md"];
  cut = false;
  starting = false;
});

const draftBody = (path: string, content: string) => ({
  branch: "main",
  path,
  content,
  base: HEAD,
  baseSha: SHA,
  updatedAt: "2026-12-14T10:00:00.000Z",
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  server,
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = drafts.get(path);
    return content === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json(draftBody(path, content));
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string; renames?: [] };
    drafts.set(body.path, body.content);
    renames.push(...(body.renames ?? []));
    return HttpResponse.json(draftBody(body.path, body.content));
  }),
  http.delete("*/projects/:projectId/repository/drafts", ({ request }) => {
    drafts.delete(new URL(request.url).searchParams.get("path")!);
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    formatRequests += 1;
    await held;
    const body = (await request.json()) as { content: string };
    formats.push(body.content);
    return HttpResponse.json({ content: body.content });
  }),
  http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(index)),
  http.post("*/projects/:projectId/repository/search", async ({ request }) => {
    searched.push(await request.json());
    return HttpResponse.json({
      branch: "main",
      head: HEAD,
      files: readers.map((path) => ({ path, draft: drafts.has(path), lines: [] })),
      total: readers.length,
      truncated: cut,
      partial: false,
      timedOut: false,
    });
  }),
  http.get("*/projects/:projectId/repository/tree", ({ request }) =>
    HttpResponse.json({
      branch: "main",
      path: new URL(request.url).searchParams.get("path") ?? "",
      entries: [],
    }),
  ),
  http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs: [] })),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path]!;
    return HttpResponse.json({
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

const editor = `/projects/boutique/editor?path=${encodeURIComponent(CHANTIERS)}`;

/** Each row of the columns: its name, its type, whether it is optional, what it takes by default. */
const rowsOf = (table: Element) =>
  [...table.querySelectorAll("tbody tr")].map((row) => {
    const [type, optional, fill] = [...row.querySelectorAll("td")];
    return [
      row.querySelector<HTMLInputElement>("th input")?.value,
      type?.textContent,
      optional?.querySelector<HTMLInputElement>("input")?.checked,
      fill?.textContent,
    ];
  });

describe("the form of a table", () => {
  it("opens on its columns: their type in words, whether they are optional, their default", async () => {
    const screen = await renderApp(editor);
    const view = screen.getByRole("group", { name: "Vue de la table" });
    await expect
      .element(view.getByRole("button", { name: "Formulaire" }), SOON)
      .toHaveAttribute("aria-pressed", "true");
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await expect.element(columns, SOON).toBeVisible();
    expect(rowsOf(columns.element())).toEqual([
      ["id", "uuid", false, "faite par la base"],
      ["nom", "texte", false, ""],
      ["adresse", "texte", true, ""],
      ["urgent", "booléen", false, "Non"],
      ["statut", "liste de choixprévu, fait", false, "prévu"],
      ["client_id", "relation vers clients", true, ""],
      ["created_at", "date et heure", false, "l'heure de l'écriture"],
    ]);
    // The key stays to the code: its name and « Facultatif » do not change, it is not taken off.
    await expect
      .element(columns.getByRole("textbox", { name: "Nom de la colonne id" }))
      .toBeDisabled();
    await expect.element(columns.getByRole("checkbox", { name: "Facultatif : id" })).toBeDisabled();
    expect(columns.getByRole("button", { name: "Retirer la colonne id" }).query()).toBeNull();
    await expect
      .element(
        screen.getByText("Renommer une colonne renomme aussi le code qui la lit.", {
          exact: false,
        }),
      )
      .toBeVisible();
  });

  it("makes a column optional or required, and takes one off", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("checkbox", { name: "Facultatif : nom" }).click(SOON);
    await expect.poll(() => formats.at(-1), SOON).toContain("  nom: text(),\n");
    await expect
      .element(columns.getByRole("checkbox", { name: "Facultatif : nom" }), SOON)
      .toBeChecked();

    await columns.getByRole("checkbox", { name: "Facultatif : adresse" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("  adresse: text().notNull(),\n");

    await columns.getByRole("button", { name: "Retirer la colonne urgent" }).click();
    await expect.poll(() => formats.at(-1), SOON).not.toContain("urgent");
    // `boolean` goes from the imports with its last column.
    expect(formats.at(-1)).toContain(
      'import { pgEnum, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";',
    );
    await expect
      .poll(() => rowsOf(columns.element()).map(([name]) => name), SOON)
      .toEqual(["id", "nom", "adresse", "statut", "client_id", "created_at"]);
  });

  it("refuses to take off a column an old version of a workflow still uses (step 9)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          ...index,
          oldVersionColumns: [
            {
              slug: "close-chantier",
              version: 1,
              path: "apps/api/src/chantiers/workflows/close-chantier.v1.workflow.ts",
              table: "chantiers",
              column: "urgent",
            },
          ],
        }),
      ),
    );
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    const written = formats.length;
    await columns.getByRole("button", { name: "Retirer la colonne urgent" }).click(SOON);

    await expect
      .element(
        screen.getByText(/^La colonne urgent est utilisée par la version 1 de close-chantier/),
        SOON,
      )
      .toBeVisible();
    expect(formats).toHaveLength(written);
    expect(rowsOf(columns.element()).map(([name]) => name)).toContain("urgent");
  });

  it("adds a column with the row of « Nouvelle table », before the date, and says what it refuses", async () => {
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Ajouter une colonne" }).click(SOON);
    const added = screen.getByRole("form", { name: "Nouvelle colonne" });
    const name = added.getByRole("textbox", { name: "Nom de la colonne 8" });
    await expect.element(name).toHaveFocus();

    // A name the table has: said, nothing written, the row kept.
    await name.fill("nom");
    await added.getByRole("button", { name: "Ajouter" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("La table a déjà sa colonne nom.");
    expect(formats).toEqual([]);

    // A relation points at the tables of the other files only.
    await name.fill("montant");
    const type = added.getByRole("combobox", { name: "Type de la colonne montant" });
    await type.selectOptions("relation");
    const target = added.getByRole("combobox", { name: "Vers la table pour montant" });
    expect(
      [...target.element().querySelectorAll("option")].map((option) => option.textContent),
    ).toEqual(["Choisir une table", "clients"]);

    await type.selectOptions("décimal");
    await added.getByRole("button", { name: "Ajouter" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("  montant: numeric({ precision: 12, scale: 2 }).notNull(),\n  created_at:");
    expect(formats.at(-1)).toContain("import { boolean, numeric, pgEnum,");
    // The row goes once written; the column is in the table.
    await expect.element(added).not.toBeInTheDocument();
    await expect
      .poll(() =>
        rowsOf(screen.getByRole("table", { name: "Colonnes de chantiers" }).element()).at(-2),
      )
      .toEqual(["montant", "décimal", false, ""]);
  });

  it("renames a column and the code that reads it through TypeScript, at its name", async () => {
    // TypeScript says it is ready in the Code view: the form asks it once it is.
    setPreferences({ tableView: "code" });
    const screen = await renderApp(editor, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de la table" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("textbox", { name: "Nom de la colonne nom" }).fill("intitule");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(screen.getByText("nom devient intitule : 2 occurrences dans 2 fichiers."), SOON)
      .toBeVisible();
    // Asked at the name of the column of chantiers, line 10, not at the one of clients.
    expect(asked[0]).toEqual({ line: 9, character: 2 });
    expect(drafts.get(REPORT)).toContain("chantier.intitule;");
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text().notNull(),");
    await expect
      .element(columns.getByRole("textbox", { name: "Nom de la colonne intitule" }), SOON)
      .toBeVisible();
  });

  /** The form of chantiers, opened once TypeScript is ready, and its column `nom` renamed. */
  const renameNom = async () => {
    setPreferences({ tableView: "code" });
    const screen = await renderApp(editor, { keepPreferences: true });
    await expect.element(screen.getByText("TypeScript prêt"), SOON).toBeVisible();
    await screen
      .getByRole("group", { name: "Vue de la table" })
      .getByRole("button", { name: "Formulaire" })
      .click();
    await screen.getByRole("textbox", { name: "Nom de la colonne nom" }).fill("intitule");
    await userEvent.keyboard("{Enter}");
    return screen;
  };

  it("renames what TypeScript refuses after it too, and says what is left to write by hand (L3)", async () => {
    readers = [CHANTIERS, REPORT, OPENING];
    // Its draft is what is renamed, not the file of the branch.
    drafts.set(OPENING, `${files[OPENING]}// draft\n`);
    const screen = await renameNom();

    await expect
      .element(
        screen.getByText(
          "nom devient intitule : 4 occurrences dans 3 fichiers. Il reste 1 endroit à corriger à la main, où TypeScript refuse ce qui lisait nom : apps/api/src/chantiers/opening.ts:5.",
        ),
        SOON,
      )
      .toBeVisible();
    expect(searched).toEqual([
      { branch: "main", query: "nom", caseSensitive: true, wholeWord: true, regex: false },
    ]);
    const written = drafts.get(OPENING)!;
    expect(written).toContain("values({ urgent: true, intitule: nom });");
    expect(written).toContain("({ intitule: nom }: typeof chantiersTable.$inferSelect) => nom;");
    expect(written).toContain("values(lignes);");
    expect(written).toContain("// draft");
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text().notNull(),");
    // Said with the draft of the table, and only there: the tool asks nothing at its commit (L4).
    expect(renames).toEqual([{ table: "chantiers", from: "nom", to: "intitule" }]);

    // Not again by the next save: the draft keeps it.
    await screen.getByRole("checkbox", { name: "Facultatif : intitule" }).click();
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text(),");
    expect(renames).toHaveLength(1);
  });

  it("says that files may still read the name when the search did not read them all (L3)", async () => {
    cut = true;
    const screen = await renameNom();
    await expect
      .element(
        screen.getByText(
          "nom devient intitule : 2 occurrences dans 2 fichiers. Tous les fichiers n'ont pas été relus : d'autres lisent peut-être encore nom.",
        ),
        SOON,
      )
      .toBeVisible();
    await expect.poll(() => drafts.get(CHANTIERS), SOON).toContain("  intitule: text().notNull(),");
  });

  it("says why a column is not renamed while TypeScript starts, and puts its name back", async () => {
    starting = true;
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    const name = columns.getByRole("textbox", { name: "Nom de la colonne nom" });
    await name.fill("intitule");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("alert"), SOON)
      .toHaveTextContent("TypeScript n'est pas prêt : réessayez dans un instant.");
    await expect.element(name).toHaveValue("nom");
    expect(drafts.size).toBe(0);
    // Échap puts back what is typed, and writes nothing.
    await name.fill("autre");
    await userEvent.keyboard("{Escape}");
    await expect.element(name).toHaveValue("nom");
  });

  it("shows its code from the switch, a choice that stays, and when it is opened at a place", async () => {
    const screen = await renderApp(editor);
    const view = screen.getByRole("group", { name: "Vue de la table" });
    await view.getByRole("button", { name: "Code" }).click(SOON);
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent, SOON)
      .toContain('snakeCase.table("chantiers"');
    expect(screen.getByRole("table", { name: "Colonnes de chantiers" }).query()).toBeNull();
    expect(getPreferences().tableView).toBe("code");
    await screen.unmount();

    const again = await renderApp(`${editor}&line=10&column=3`);
    await expect
      .element(
        again.getByRole("group", { name: "Vue de la table" }).getByRole("button", { name: "Code" }),
        SOON,
      )
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() => document.querySelector(".cm-activeLine")?.textContent, SOON)
      .toContain("nom: text().notNull(),");
  });
});

// « Par défaut » was read only: « quantite » at 1, « actif » at Oui had to be written in the code
// (gardening test of 2026-12-15, K9).
describe("the default of a column", () => {
  const fillOf = (table: Element, name: string) =>
    rowsOf(table)
      .find(([column]) => column === name)
      ?.at(-1);

  it("is typed or picked in its popover, changed and taken off (K9)", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("button", { name: "Valeur par défaut de nom" }).click(SOON);
    const nom = screen.getByRole("dialog", { name: "Valeur par défaut · nom" });
    await nom.getByRole("textbox", { name: "Valeur" }).fill("Sans nom");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('  nom: text().notNull().default("Sans nom"),\n');
    await expect.poll(() => fillOf(columns.element(), "nom"), SOON).toBe("Sans nom");
    await nom.getByRole("textbox", { name: "Valeur" }).fill("");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("  nom: text().notNull(),\n");
    // Read back: until then, Échap undoes what is typed before it closes the popover.
    await expect.poll(() => fillOf(columns.element(), "nom"), SOON).toBe("");
    await userEvent.keyboard("{Escape}");

    await columns.getByRole("button", { name: "Valeur par défaut de urgent" }).click();
    const urgent = screen.getByRole("dialog", { name: "Valeur par défaut · urgent" });
    await urgent.getByRole("combobox", { name: "Valeur" }).selectOptions("Oui");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("  urgent: boolean().notNull().default(true),\n");
    await expect.poll(() => fillOf(columns.element(), "urgent"), SOON).toBe("Oui");
    await userEvent.keyboard("{Escape}");

    await columns.getByRole("button", { name: "Valeur par défaut de created_at" }).click();
    const date = screen.getByRole("dialog", { name: "Valeur par défaut · created_at" });
    await expect
      .element(date.getByRole("combobox", { name: "Valeur" }))
      .toHaveDisplayValue("L'heure de l'écriture");
  });

  it("is typed with a column added, and goes when its type changes (K9)", async () => {
    const screen = await renderApp(editor);
    await screen.getByRole("button", { name: "Ajouter une colonne" }).click(SOON);
    const added = screen.getByRole("form", { name: "Nouvelle colonne" });
    await added.getByRole("textbox", { name: "Nom de la colonne 8" }).fill("quantite");
    const fallback = added.getByRole("textbox", { name: "Par défaut pour quantite" });
    await fallback.fill("une");
    const type = added.getByRole("combobox", { name: "Type de la colonne quantite" });
    await type.selectOptions("entier");
    await expect.element(fallback).toHaveValue("");
    await fallback.fill("1,5");
    await added.getByRole("button", { name: "Ajouter" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("La valeur par défaut de quantite, 1,5, n'est pas un nombre entier.");
    expect(formats).toEqual([]);

    await fallback.fill("1");
    await added.getByRole("button", { name: "Ajouter" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("  quantite: integer().notNull().default(1),\n  created_at:");
  });

  it("says under its field what the column would not hold, and leaves code to the code (K9)", async () => {
    const screen = await renderApp(`/projects/boutique/editor?path=${encodeURIComponent(HEURES)}`);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await columns.getByRole("button", { name: "Valeur par défaut de heures" }).click(SOON);
    const popover = screen.getByRole("dialog", { name: "Valeur par défaut · heures" });
    await popover.getByRole("textbox", { name: "Valeur" }).fill("beaucoup");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(popover.getByText("La valeur par défaut de heures, beaucoup, n'est pas un nombre."))
      .toBeVisible();
    expect(formats).toEqual([]);
    // The key is made by the database, the list is code: neither has a button.
    for (const name of ["id", "tags"]) {
      expect(
        columns.getByRole("button", { name: `Valeur par défaut de ${name}` }).query(),
      ).toBeNull();
    }
  });
});

// Changing the type of a column did nothing: the form had no way to (#455).
describe("the type of a column", () => {
  it("is picked in its popover, with the values of a list, and written in its chain", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("button", { name: "Type de adresse" }).click(SOON);
    const adresse = screen.getByRole("dialog", { name: "Type · adresse" });
    const change = adresse.getByRole("button", { name: "Changer le type" });
    // Its own type is nothing to change.
    await expect.element(change).toBeDisabled();
    await adresse.getByRole("combobox", { name: "Type" }).selectOptions("liste de choix");
    await expect.element(change).toBeDisabled();
    await adresse.getByRole("textbox", { name: "Ajouter une valeur à adresse" }).fill("rue");
    await userEvent.keyboard("{Enter}");
    await change.click();
    await expect.poll(() => formats.at(-1), SOON).toContain("  adresse: chantiersAdresseEnum(),\n");
    expect(formats.at(-1)).toContain(
      'export const chantiersAdresseEnum = pgEnum("chantiers_adresse", ["rue"]);',
    );
    await expect.element(adresse).not.toBeInTheDocument();

    // The key stays the code's.
    expect(columns.getByRole("button", { name: "Type de id" }).query()).toBeNull();
  });

  it("keeps the rest of its chain, and drops a default the new type does not mean", async () => {
    const screen = await renderApp(editor);
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("button", { name: "Type de urgent" }).click(SOON);
    const urgent = screen.getByRole("dialog", { name: "Type · urgent" });
    await urgent.getByRole("combobox", { name: "Type" }).selectOptions("entier");
    await urgent.getByRole("button", { name: "Changer le type" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("  urgent: integer().notNull(),\n");
  });
});

// At 1440 px the form kept to 48rem: to reach the constraints of a column one scrolled its name out
// of sight (test of 2026-12-15, K7).
describe("the width of the form", () => {
  it("takes the room of the page, and keeps the names in sight when it scrolls all the same (K7)", async () => {
    await page.viewport(1440, 900);
    onTestFinished(() => page.viewport(1280, 800));
    const screen = await renderApp(
      `/projects/boutique/editor?path=${encodeURIComponent(CHANTIERS)}`,
    );
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await expect.element(columns, SOON).toBeVisible();
    const scroller = columns.element().parentElement!;
    expect(scroller.scrollWidth).toBe(scroller.clientWidth);

    // In a narrow window: scrolled to its end, the last buttons and the names are both in sight.
    await page.viewport(1100, 900);
    await expect.poll(() => scroller.scrollWidth - scroller.clientWidth, SOON).toBeGreaterThan(40);
    scroller.scrollLeft = scroller.scrollWidth;
    const name = columns.getByRole("textbox", { name: "Nom de la colonne nom" }).element();
    await expect
      .poll(() => name.getBoundingClientRect().left - scroller.getBoundingClientRect().left)
      .toBeGreaterThanOrEqual(0);
    // Above the cells that pass under it, not behind them.
    const at = name.getBoundingClientRect();
    expect(document.elementFromPoint(at.left + 20, at.top + at.height / 2)).toBe(name);
  });
});

const heuresEditor = `/projects/boutique/editor?path=${encodeURIComponent(HEURES)}`;

/** The chips of a column's constraints, in its row. */
const chipsOf = (table: Element, name: string) => {
  const row = [...table.querySelectorAll("tbody tr")].find(
    (each) => each.querySelector<HTMLInputElement>("th input")?.value === name,
  );
  return [...(row?.querySelectorAll("li") ?? [])].map((chip) => chip.textContent);
};

// Gardening test of 2026-12-13, J23: nothing kept the hours of a row from being negative. The
// constraints of a field (G3), on a column, written as checks of its table, which the database
// meets at every write.
describe("the constraints of a column", () => {
  it("bounds a number and makes it unique from its popover, written as checks of its table", async () => {
    const screen = await renderApp(heuresEditor);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await columns.getByRole("button", { name: "Contraintes de heures" }).click(SOON);
    const popover = screen.getByRole("dialog", { name: "Contraintes · heures" });
    await popover.getByRole("textbox", { name: "Minimum" }).fill("0");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('check("heures_min", sql`${table.heures} >= 0`)');
    await popover.getByRole("textbox", { name: "Multiple de" }).fill("0,25");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('check("heures_multiple_of", sql`${table.heures} % 0.25 = 0`)');
    await popover.getByRole("checkbox", { name: "Sans doublon" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('heures: numeric({ mode: "number" }).notNull().unique(),');
    // The check of the code stays as it is, the bound written before too.
    expect(formats.at(-1)).toContain("between 0 and 24");
    expect(formats.at(-1)).toContain('check("heures_min"');
    await expect
      .poll(() => chipsOf(columns.element(), "heures"), SOON)
      .toEqual(["≥ 0", "multiple de 0,25", "sans doublon"]);
  });

  // The first one still on its way when the second is typed: composed from the column before the
  // first, the second keeps it (J24 of a field, on a column).
  it("keeps two bounds typed one after the other", async () => {
    const screen = await renderApp(heuresEditor);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await columns.getByRole("button", { name: "Contraintes de heures" }).click(SOON);
    const popover = screen.getByRole("dialog", { name: "Contraintes · heures" });
    const release = holdFormat();
    await popover.getByRole("textbox", { name: "Minimum" }).fill("0");
    await popover.getByRole("textbox", { name: "Maximum" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await popover.getByRole("textbox", { name: "Maximum" }).fill("12");
    await userEvent.keyboard("{Tab}");
    release();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('check("heures_max", sql`${table.heures} <= 12`)');
    expect(formats.at(-1)).toContain('check("heures_min", sql`${table.heures} >= 0`)');
    await expect.poll(() => chipsOf(columns.element(), "heures"), SOON).toEqual(["≥ 0", "≤ 12"]);
  });

  // The first constraint of a table adds `check` to its imports, above its columns: their rows, known
  // by their place in the file, were made again, and what was being typed was lost (gardening test
  // of 2026-12-15, K6).
  it("keeps the popover, and what is typed in it, as the first constraint of a table is written (K6)", async () => {
    const screen = await renderApp(
      `/projects/boutique/editor?path=${encodeURIComponent(CHANTIERS)}`,
    );
    const columns = screen.getByRole("table", { name: "Colonnes de chantiers" });
    await columns.getByRole("button", { name: "Contraintes de nom" }).click(SOON);
    const popover = screen.getByRole("dialog", { name: "Contraintes · nom" });
    await popover.getByRole("textbox", { name: "Longueur min." }).fill("2");
    await userEvent.keyboard("{Tab}");
    await expect.element(popover.getByRole("textbox", { name: "Longueur max." })).toHaveFocus();
    await userEvent.keyboard("8");
    await expect.poll(() => formats.at(-1), SOON).toMatch(/import \{[^}]*\bcheck\b/);
    await expect.poll(() => chipsOf(columns.element(), "nom"), SOON).toEqual(["2 car. min."]);

    await expect.element(popover.getByRole("textbox", { name: "Longueur max." })).toHaveFocus();
    await userEvent.keyboard("0{Tab}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('check("nom_max_length", sql`char_length(${table.nom}) <= 80`)');
    await expect.element(popover).toBeVisible();
  });

  it("offers each column what its type takes, and lists the checks of the code apart", async () => {
    const screen = await renderApp(heuresEditor);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await expect.element(columns, SOON).toBeVisible();
    // Read from its check: the length of a text.
    expect(chipsOf(columns.element(), "code")).toEqual(["10 car. max."]);
    await columns.getByRole("button", { name: "Contraintes de code" }).click();
    const code = screen.getByRole("dialog", { name: "Contraintes · code" });
    await expect.element(code.getByRole("textbox", { name: "Longueur max." })).toHaveValue("10");
    await expect.element(code.getByRole("textbox", { name: "Motif" })).toBeVisible();
    expect(code.getByRole("textbox", { name: "Minimum" }).query()).toBeNull();
    await userEvent.keyboard("{Escape}");

    await columns.getByRole("button", { name: "Contraintes de jour" }).click();
    const jour = screen.getByRole("dialog", { name: "Contraintes · jour" });
    await expect.element(jour.getByRole("textbox", { name: "Après" })).toBeVisible();
    await expect.element(jour.getByRole("textbox", { name: "Avant" })).toBeVisible();
    await userEvent.keyboard("{Escape}");

    // A list counts its elements, and is not « Sans doublon », which a field's list means.
    await columns.getByRole("button", { name: "Contraintes de tags" }).click();
    const tags = screen.getByRole("dialog", { name: "Contraintes · tags" });
    await expect.element(tags.getByRole("textbox", { name: "Éléments min." })).toBeVisible();
    expect(tags.getByRole("checkbox", { name: "Sans doublon" }).query()).toBeNull();
    await userEvent.keyboard("{Escape}");

    // The key stays to the code.
    expect(columns.getByRole("button", { name: "Contraintes de id" }).query()).toBeNull();
    const rules = screen.getByRole("list", { name: "Règles écrites dans le code" });
    await expect
      .element(rules.getByRole("listitem"))
      .toHaveTextContent('check("heures_bornees", sql`${table.heures} between 0 and 24`)');
  });

  it("says under its field what the database cannot take, and writes nothing", async () => {
    const screen = await renderApp(heuresEditor);
    const columns = screen.getByRole("table", { name: "Colonnes de heures" });
    await columns.getByRole("button", { name: "Contraintes de code" }).click(SOON);
    const code = screen.getByRole("dialog", { name: "Contraintes · code" });
    await code.getByRole("textbox", { name: "Motif" }).fill("/^[A-Z]+$/g");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(
        code.getByText("Seul le drapeau i (sans tenir compte de la casse) passe dans la base."),
        SOON,
      )
      .toBeVisible();
    expect(formats).toEqual([]);
  });
});
