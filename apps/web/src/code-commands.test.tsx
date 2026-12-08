// The commands of the Code view (F-code-outils, F-raccourcis): go to a definition (F12, Ctrl and a
// click), the references of a name (Maj F12), rename it (F2), format the file (Maj Alt F), save at
// once (Ctrl S), and the menu of a right click. TypeScript is a fake that answers about the words
// of the text it was sent.
import "./styles.css";
import { EditorView } from "@codemirror/view";
import { HttpResponse, http, ws } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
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

const WORKFLOW = "apps/api/src/orders/ship-order.workflow.ts";
const PRICE = "apps/api/src/orders/price.ts";
const EVENT = "apps/api/src/orders/order-created.event.ts";
const MANIFEST = "apps/api/package.json";
const files: Record<string, string> = {
  [WORKFLOW]: `import { Step } from "@repo/workflow";

import { orderCreatedEvent } from "#src/orders/order-created.event";
import { priceOf } from "#src/orders/price";

@Workflow({ slug: "ship-order", trigger: { type: "event", event: orderCreatedEvent.name } })
export class ShipOrderWorkflow {
  async run(input: { order_id: string }) {
    const total = await this.label(input.order_id);
    return total;
  }

  @Step({ attempts: 3 })
  async label(order: string) {
    return priceOf(order);
  }
}
`,
  [PRICE]: `export function priceOf(order: string) {
  return order.length;
}
`,
  [MANIFEST]: `{ "name": "@boutique/api", "private": true }
`,
  [EVENT]: `export const orderCreatedEvent = defineEvent("order.created", z.object({ order_id: z.uuid() }));\n`,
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

/** The text of each file as TypeScript has it: the one opened as sent, the others as on disk. */
const opened = new Map<string, string>();
const textOf = (path: string) => opened.get(path) ?? files[path] ?? "";
const uriOf = (path: string) => `${ROOT}${path}`;
const received: Message[] = [];
/** TypeScript still starting: it does not answer `initialize`. */
let starting = false;

/** Where each name the fake knows is declared, and in which files it is used. */
const NAMES: Record<
  string,
  { declared: () => { uri: string; range: Range } | null; in: string[] }
> = {
  label: {
    declared: () => ({
      uri: uriOf(WORKFLOW),
      range: occurrences(textOf(WORKFLOW), "label")[1]!,
    }),
    in: [WORKFLOW],
  },
  priceOf: {
    declared: () => ({ uri: uriOf(PRICE), range: occurrences(textOf(PRICE), "priceOf")[0]! }),
    in: [WORKFLOW, PRICE],
  },
  Step: {
    declared: () => ({
      uri: `${ROOT}node_modules/@repo/workflow/src/index.ts`,
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } },
    }),
    in: [WORKFLOW],
  },
};

const lsp = ws.link("ws://*/api/projects/:projectId/repository/lsp");
const server = lsp.addEventListener("connection", ({ client }) => {
  client.addEventListener("message", (event) => {
    const message = JSON.parse(typeof event.data === "string" ? event.data : "{}") as Message;
    received.push(message);
    const answer = (result: unknown) =>
      client.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    const params = message.params as {
      textDocument?: { uri: string; text?: string };
      position?: Position;
      contentChanges?: { text: string }[];
      newName?: string;
    };
    const path = params?.textDocument?.uri.slice(ROOT.length) ?? "";
    const at = params?.position && wordAt(textOf(path), params.position);
    const known = at && NAMES[at.word];
    switch (message.method) {
      case "initialize":
        if (!starting) answer({ capabilities: { definitionProvider: true, renameProvider: true } });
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
      case "textDocument/definition":
        answer(known ? known.declared() : null);
        break;
      case "textDocument/references":
        answer(
          known
            ? known.in.flatMap((file) =>
                occurrences(textOf(file), at.word).map((range) => ({ uri: uriOf(file), range })),
              )
            : [],
        );
        break;
      case "textDocument/prepareRename":
        answer(known && at.word !== "Step" ? at.range : null);
        break;
      case "textDocument/rename":
        answer(
          known
            ? {
                changes: Object.fromEntries(
                  known.in.map((file) => [
                    uriOf(file),
                    occurrences(textOf(file), at.word).map((range) => ({
                      range,
                      newText: params.newName,
                    })),
                  ]),
                ),
              }
            : null,
        );
        break;
      default:
        if (message.id !== undefined) answer(null);
    }
  });
});

/** The drafts the fake API keeps, and the saves it was asked. */
const drafts = new Map<string, string>();
const saves: { path: string; content: string; at: number }[] = [];
const formats: string[] = [];
/** The files whose save the fake API refuses. */
const refused = new Set<string>();
let formatted: ((content: string) => string) | undefined;

beforeEach(() => {
  opened.clear();
  received.length = 0;
  drafts.clear();
  saves.length = 0;
  formats.length = 0;
  refused.clear();
  formatted = undefined;
  starting = false;
  setPreferences({ editorView: "code" });
});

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
  server,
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
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json(draftBody(path, content));
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    if (refused.has(body.path)) {
      return HttpResponse.json({ statusCode: 500, problem: "internal" }, { status: 500 });
    }
    saves.push({ ...body, at: performance.now() });
    drafts.set(body.path, body.content);
    return HttpResponse.json(draftBody(body.path, body.content));
  }),
  http.delete("*/projects/:projectId/repository/drafts", ({ request }) => {
    drafts.delete(new URL(request.url).searchParams.get("path")!);
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    formats.push(body.path);
    return HttpResponse.json({ content: formatted ? formatted(body.content) : body.content });
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      truncated: false,
      problems: [],
      elements: [
        {
          kind: "event",
          path: EVENT,
          at: { from: 0, to: 10, line: 1, endLine: 1 },
          declaredAs: "orderCreatedEvent",
          name: "order.created",
          fields: ["order_id"],
        },
      ],
    }),
  ),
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

/** The editor at a file, in the Code view. */
async function open(path = WORKFLOW) {
  const screen = await renderApp(`/projects/boutique/editor?path=${encodeURIComponent(path)}`, {
    keepPreferences: true,
  });
  await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
  // The editor comes in a chunk of its own, which may come after TypeScript.
  await expect.poll(() => document.querySelector(".cm-editor")).not.toBeNull();
  return screen;
}

const view = () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;

/** Puts the caret in the nth occurrence of a word of the code, its second letter. */
function caretOn(word: string, nth = 0) {
  const editor = view();
  const text = editor.state.doc.toString();
  let at = -1;
  for (let count = 0; count <= nth; count += 1) at = text.indexOf(word, at + 1);
  editor.dispatch({ selection: { anchor: at + 1 } });
  editor.focus();
  return at + 1;
}

const code = () => view().state.doc.toString();

describe("the commands of the Code view", () => {
  it("goes to a definition in the file with F12, and to one in another file with Ctrl and a click", async () => {
    const screen = await open();

    caretOn("label", 0);
    await userEvent.keyboard("{F12}");
    await expect.element(screen.getByText("Ln 14, Col 9")).toBeVisible();

    // Ctrl and a click on a name: its definition, in the file that declares it.
    const editor = view();
    const call = code().lastIndexOf("priceOf") + 2;
    const place = editor.coordsAtPos(call)!;
    editor.contentDOM.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        ctrlKey: true,
        button: 0,
        clientX: place.left + 1,
        clientY: (place.top + place.bottom) / 2,
      }),
    );
    await expect.poll(() => screen.router.state.location.search.path).toBe(PRICE);
    await expect.element(screen.getByRole("heading", { name: "price.ts", level: 1 })).toBeVisible();
    await expect.element(screen.getByText("Ln 1, Col 17")).toBeVisible();
    // Once there, the address forgets the place: Back or a reload asks for the file alone.
    await expect.poll(() => screen.router.state.location.search.line).toBeUndefined();
  });

  it("says a definition outside the repository, and a place with no name", async () => {
    const screen = await open();

    caretOn("Step");
    await userEvent.keyboard("{F12}");
    await expect
      .element(
        screen.getByText(
          "Sa définition est hors du dépôt : node_modules/@repo/workflow/src/index.ts.",
        ),
      )
      .toBeVisible();

    caretOn("attempts");
    await userEvent.keyboard("{F12}");
    await expect
      .element(screen.getByText("Aucune définition ici : placez le curseur sur un nom."))
      .toBeVisible();
  });

  it("lists the references of a name by file under the code, each opening its place", async () => {
    const screen = await open();

    caretOn("priceOf", 1);
    await userEvent.keyboard("{Shift>}{F12}{/Shift}");
    const panel = screen.getByRole("region", { name: /Références de priceOf/ });
    await expect.element(panel).toBeVisible();
    // Opened from the keys, the list has the focus; Escape gives the code its focus back.
    await expect.element(panel.getByRole("heading", { level: 2 })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(panel).not.toBeInTheDocument();
    expect(document.activeElement).toBe(view().contentDOM);
    await userEvent.keyboard("{Shift>}{F12}{/Shift}");
    await panel.getByRole("button", { name: "Fermer les références" }).click();
    await expect.element(panel).not.toBeInTheDocument();
    expect(document.activeElement).toBe(view().contentDOM);

    await userEvent.keyboard("{Shift>}{F12}{/Shift}");
    await expect.element(panel).toBeVisible();
    await expect.element(panel.getByText("· 3 références dans 2 fichiers")).toBeVisible();
    // This file first, then the other, each line as its file has it.
    const lines = panel.getByRole("button", { name: /priceOf/ });
    await expect
      .poll(() => lines.elements().map((line) => line.textContent))
      .toEqual([
        '4import { priceOf } from "#src/orders/price";',
        "15return priceOf(order);",
        "1export function priceOf(order: string) {",
      ]);

    await lines.nth(1).click();
    await expect.element(screen.getByText("Ln 15, Col 12")).toBeVisible();
    await lines.nth(2).click();
    await expect.poll(() => screen.router.state.location.search.path).toBe(PRICE);
    await expect.element(screen.getByText("Ln 1, Col 17")).toBeVisible();
  });

  it("renames a name in its file with F2, in one step of the history", async () => {
    const screen = await open();

    caretOn("label", 0);
    await userEvent.keyboard("{F2}");
    const field = screen.getByRole("textbox", { name: "Nouveau nom de label" });
    await expect.element(field).toHaveFocus();
    await expect.element(field).toHaveAccessibleDescription("2 occurrences dans ce fichier");
    await field.fill("buyLabel");
    await userEvent.keyboard("{Enter}");

    await expect.poll(code).toContain("await this.buyLabel(input.order_id)");
    expect(code()).toContain("async buyLabel(order: string)");
    expect(code()).not.toMatch(/\blabel\b/);
    await expect.element(screen.getByText("label devient buyLabel : 2 occurrences.")).toBeVisible();
    // Saved as a draft, as typing is.
    await expect.poll(() => drafts.get(WORKFLOW)).toContain("async buyLabel(");
    // Ctrl Z takes the whole rename back.
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(code).toBe(files[WORKFLOW]);
    // Back to the file as read, it has no draft any more.
    await expect.poll(() => drafts.has(WORKFLOW)).toBe(false);
  });

  it("renames in the other files too, as their drafts", async () => {
    const screen = await open();

    caretOn("priceOf", 1);
    await userEvent.keyboard("{F2}");
    const field = screen.getByRole("textbox", { name: "Nouveau nom de priceOf" });
    await expect
      .element(field)
      .toHaveAccessibleDescription("2 occurrences dans ce fichier, 1 autre dans 1 fichier");
    await field.fill("costOf");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(screen.getByText("priceOf devient costOf : 3 occurrences dans 2 fichiers."))
      .toBeVisible();
    expect(drafts.get(PRICE)).toBe(files[PRICE]!.replace("priceOf", "costOf"));
    expect(code().match(/costOf/g)).toHaveLength(2);
    // The file open is saved as a draft too, as typing is.
    await expect.poll(() => drafts.get(WORKFLOW)).toContain("return costOf(order);");
  });

  it("renames nothing when another file's draft moved since TypeScript read it", async () => {
    drafts.set(PRICE, `// The price of an order.\n${files[PRICE]}`);
    const screen = await open();

    caretOn("priceOf", 1);
    await userEvent.keyboard("{F2}");
    await screen.getByRole("textbox", { name: "Nouveau nom de priceOf" }).fill("costOf");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(
        screen.getByText(
          `${PRICE} a changé depuis que TypeScript l'a lu (son brouillon) : priceOf n'est renommé nulle part. Renommez-le à la main.`,
        ),
      )
      .toBeVisible();
    expect(code()).toBe(files[WORKFLOW]);
    expect(saves).toEqual([]);
  });

  it("renames nothing in the file open when another file cannot be saved, and says so", async () => {
    refused.add(PRICE);
    const screen = await open();

    caretOn("priceOf", 1);
    await userEvent.keyboard("{F2}");
    await screen.getByRole("textbox", { name: "Nouveau nom de priceOf" }).fill("costOf");
    await userEvent.keyboard("{Enter}");

    await expect.element(screen.getByText(/^priceOf n'est renommé nulle part : /)).toBeVisible();
    expect(code()).toBe(files[WORKFLOW]);
    expect(saves).toEqual([]);
  });

  it("refuses a rename where there is no name, and a new name that is none", async () => {
    const screen = await open();

    caretOn("attempts");
    await userEvent.keyboard("{F2}");
    await expect
      .element(screen.getByText("Rien à renommer ici : placez le curseur sur un nom."))
      .toBeVisible();

    caretOn("label", 1);
    await userEvent.keyboard("{F2}");
    await screen.getByRole("textbox", { name: "Nouveau nom de label" }).fill("2 labels");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(
        screen.getByText("« 2 labels » n'est pas un nom : des lettres, des chiffres, _ ou $."),
      )
      .toBeVisible();
    expect(code()).toBe(files[WORKFLOW]);

    // Escape gives the field up, and the code has the focus again.
    await userEvent.keyboard("{F2}");
    await expect
      .element(screen.getByRole("textbox", { name: "Nouveau nom de label" }))
      .toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("textbox", { name: "Nouveau nom de label" }))
      .not.toBeInTheDocument();
    expect(document.activeElement).toBe(view().contentDOM);
  });

  it("formats the file with Maj Alt F and its button, as the project's formatter does", async () => {
    formatted = (content) => content.replace("{ attempts: 3 }", "{\n    attempts: 3,\n  }");
    const screen = await open();

    const button = screen.getByRole("button", { name: "Formater le fichier" });
    await expect.element(button).toHaveAttribute("title", "Formater le fichier (Maj Alt F)");
    await expect.element(button).toHaveAttribute("aria-keyshortcuts", "Shift+Alt+F");
    caretOn("label");
    await userEvent.keyboard("{Shift>}{Alt>}f{/Alt}{/Shift}");
    await expect.poll(code).toContain("@Step({\n    attempts: 3,\n  })");
    expect(formats).toEqual([WORKFLOW]);

    await button.click();
    await expect.element(screen.getByText("Le fichier était déjà formaté.")).toBeVisible();
    // Formatted, the file is saved as a draft, as typing is.
    await expect.poll(() => drafts.get(WORKFLOW)).toContain("attempts: 3,");
  });

  it("saves the draft at once with Ctrl S, without the wait of typing", async () => {
    await open();

    // At the end of the name `total` it returns.
    const editor = view();
    editor.dispatch({
      selection: { anchor: code().indexOf("return total;") + "return total".length },
    });
    editor.focus();
    await userEvent.keyboard("s");
    const pressed = performance.now();
    await userEvent.keyboard("{Control>}s{/Control}");
    await expect.poll(() => saves.length).toBe(1);
    // Typing waits 600 ms before it is saved: Ctrl S does not.
    expect(saves[0]!.at - pressed).toBeLessThan(500);
    expect(saves[0]!.content).toContain("return totals;");
  });

  it("opens a menu of its own on a right click: the commands, the clipboard, the drawer of a step", async () => {
    const screen = await open();

    const editor = view();
    const rightClick = (offset: number) => {
      const place = editor.coordsAtPos(offset)!;
      editor.contentDOM.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: place.left + 1,
          clientY: (place.top + place.bottom) / 2,
        }),
      );
    };

    // On the import of a name, out of any step: its caret goes there, nothing is selected.
    rightClick(code().indexOf("priceOf") + 2);
    const menu = screen.getByRole("menu", { name: "Actions sur le code" });
    await expect.element(menu).toBeVisible();
    await expect
      .poll(() =>
        menu
          .getByRole("menuitem")
          .elements()
          .map((item) => item.textContent),
      )
      .toEqual([
        "Aller à la définitionF12",
        "Trouver les référencesMaj F12",
        "Renommer le symboleF2",
        "Formater le fichierMaj Alt F",
        "CouperCtrl X",
        "CopierCtrl C",
        "CollerCtrl V",
      ]);
    await expect
      .element(menu.getByRole("menuitem", { name: /Copier/ }))
      .toHaveAttribute("aria-disabled", "true");
    await menu.getByRole("menuitem", { name: /Aller à la définition/ }).click();
    await expect.poll(() => screen.router.state.location.search.path).toBe(PRICE);
  });

  it("opens the drawer of the step it is in from the menu of a right click", async () => {
    const screen = await open();
    // The menu reads the steps of the file as it opens. The file is read in the browser after its
    // editor shows, at a lower priority: later still while other tests load the browser.
    await expect.poll(() => document.querySelector('[data-element="workflow"]')).not.toBeNull();

    const editor = view();
    const place = editor.coordsAtPos(code().indexOf("return priceOf") + 2)!;
    editor.contentDOM.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: place.left + 1,
        clientY: (place.top + place.bottom) / 2,
      }),
    );
    const menu = screen.getByRole("menu", { name: "Actions sur le code" });
    await menu.getByRole("menuitem", { name: "Ouvrir dans le tiroir" }).click();

    await expect.element(screen.getByRole("complementary", { name: /^label/ })).toBeVisible();
    expect(getPreferences().editorView).toBe("pile");
  });

  it("says TypeScript is not ready while it starts", async () => {
    starting = true;
    const screen = await renderApp(
      `/projects/boutique/editor?path=${encodeURIComponent(WORKFLOW)}`,
      {
        keepPreferences: true,
      },
    );
    await expect.element(screen.getByText("TypeScript démarre…")).toBeVisible();
    await expect.poll(() => document.querySelector(".cm-editor") && code()).toBe(files[WORKFLOW]);

    caretOn("label");
    await userEvent.keyboard("{F12}");
    await expect
      .element(screen.getByText("TypeScript n'est pas prêt : réessayez dans un instant."))
      .toBeVisible();
    expect(received.map((message) => message.method)).not.toContain("textDocument/definition");
  });

  it("asks TypeScript nothing in a file it does not read, and formats only TypeScript", async () => {
    const screen = await renderApp(
      `/projects/boutique/editor?path=${encodeURIComponent(MANIFEST)}`,
      {
        keepPreferences: true,
      },
    );
    await expect.poll(() => document.querySelector(".cm-editor") && code()).toBe(files[MANIFEST]);
    await expect
      .element(screen.getByRole("button", { name: "Chercher dans le fichier" }))
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Formater le fichier" }).query()).toBeNull();

    caretOn("private");
    await userEvent.keyboard("{F12}");
    await expect
      .element(
        screen.getByText(
          "TypeScript ne lit pas ce fichier : ses noms n'ont ni définition ni références.",
        ),
      )
      .toBeVisible();
    await userEvent.keyboard("{Shift>}{Alt>}f{/Alt}{/Shift}");
    await expect
      .element(screen.getByText("Seuls les fichiers TypeScript (.ts) se formatent ici."))
      .toBeVisible();
    expect(formats).toEqual([]);

    // Its menu offers the clipboard, not what TypeScript or the formatter would do.
    const editor = view();
    const place = editor.coordsAtPos(code().indexOf("private") + 2)!;
    editor.contentDOM.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: place.left + 1,
        clientY: (place.top + place.bottom) / 2,
      }),
    );
    const menu = screen.getByRole("menu", { name: "Actions sur le code" });
    for (const name of [
      /Aller à la définition/,
      /Trouver les références/,
      /Renommer le symbole/,
      /Formater le fichier/,
    ]) {
      await expect
        .element(menu.getByRole("menuitem", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
    await expect
      .element(menu.getByRole("menuitem", { name: /Coller/ }))
      .not.toHaveAttribute("aria-disabled");
  });

  it("lists the keys of the editor in the sheet of the shortcuts", async () => {
    const screen = await open();

    // A key alone is no shortcut while the code has the focus: it types.
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("?");
    const sheet = screen.getByRole("dialog", { name: "Raccourcis clavier" });
    await expect.element(sheet.getByRole("heading", { name: "Éditeur" })).toBeVisible();
    await expect.element(sheet.getByText("Renommer le symbole")).toBeVisible();
    await expect.element(sheet.getByText("Formater le fichier")).toBeVisible();
  });
});
