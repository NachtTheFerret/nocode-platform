import "./styles.css";
import { autocompletion, startCompletion } from "@codemirror/autocomplete";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { HttpResponse, http, ws } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { lockOf } from "#src/components/file-editor";
import { hoverDom, languageServer, offsetOf, positionOf } from "#src/components/language-server";
import { LanguageServerClient, ROOT, statusOfClose } from "#src/lib/language-server";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const PATH = "apps/api/src/main.ts";
const TEXT = 'const count: number = "trois";\nconst list = [1, 2, 3];\n';

const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};

type Position = { line: number; character: number };
type Message = { id?: number; method?: string; params?: Record<string, unknown> };

/**
 * The trigger characters TypeScript 7 declares: it refuses (-32603) a completion asked with any
 * other one.
 */
const TRIGGER_CHARACTERS = [".", '"', "'", "`", "/", "@", "<", "#", " ", "*"];

/** What the fake server received, and whether it closes as the executor does when not installed. */
const received: Message[] = [];
let closeWith: number | undefined;
/** Set by a test, `initialize` is answered only when the test calls what this is given. */
let holdInitialize: ((answer: () => void) => void) | undefined;
/** The text of the file as the server has it: what the editor last sent. */
let text = "";

beforeEach(() => {
  received.length = 0;
  closeWith = undefined;
  holdInitialize = undefined;
  text = "";
});

/**
 * What TypeScript completes before a position: the files of a folder over the whole fragment of
 * path (`./file-pa`), the members of an array after a dot, or the names of the file.
 */
function completionsAt({ line, character }: Position) {
  const before = (text.split("\n")[line] ?? "").slice(0, character);
  const fragment = /\.\/([\w-]*)$/.exec(before)?.[1];
  if (fragment !== undefined) {
    const range = {
      start: { line, character: character - fragment.length },
      end: { line, character },
    };
    return { items: [{ label: "file-pane", kind: 17, textEdit: { range, newText: "file-pane" } }] };
  }
  if (before.endsWith(".")) {
    return {
      items: [
        { label: "map", kind: 2, sortText: "11", detail: "(method) Array<number>.map" },
        { label: "length", kind: 10, sortText: "11", detail: "(property) length: number" },
      ],
    };
  }
  return {
    items: [
      { label: "list", kind: 6, detail: "const list: number[]" },
      { label: "count", kind: 6, detail: "const count: number" },
    ],
  };
}

/**
 * A language server as the project's TypeScript 7 answers: a type error on the first line, the
 * completions of `completionsAt`, what a name is.
 */
const lsp = ws.link("ws://*/api/projects/:projectId/repository/lsp");
const server = lsp.addEventListener("connection", ({ client }) => {
  if (closeWith !== undefined) {
    client.close(closeWith, "not_installed");
    return;
  }
  client.addEventListener("message", (event) => {
    const message = JSON.parse(typeof event.data === "string" ? event.data : "{}") as Message;
    received.push(message);
    const answer = (result: unknown) =>
      client.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    switch (message.method) {
      case "initialize": {
        const ready = () =>
          answer({
            capabilities: {
              completionProvider: { triggerCharacters: TRIGGER_CHARACTERS },
              hoverProvider: true,
            },
          });
        if (holdInitialize) holdInitialize(ready);
        else ready();
        break;
      }
      case "textDocument/didOpen": {
        const opened = (message.params as { textDocument: { uri: string; text: string } })
          .textDocument;
        if (asksMain(message)) text = opened.text;
        break;
      }
      case "textDocument/didChange":
        if (!asksMain(message)) break;
        text = (message.params as { contentChanges: { text: string }[] }).contentChanges.at(
          -1,
        )!.text;
        break;
      case "textDocument/diagnostic":
        answer({
          kind: "full",
          items: [
            // As TypeScript 7 does of a file that is neither in the branch nor open.
            ...(asksMain(message) && text.includes("paid.event") && !isOpen(PAID_EVENT)
              ? [
                  {
                    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } },
                    severity: 1,
                    message: "Cannot find module '#src/events/paid.event'.",
                  },
                ]
              : []),
            // The error goes once the text no longer gives a text to `count`.
            ...(asksMain(message) && text.includes('"trois"')
              ? [
                  {
                    range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
                    severity: 1,
                    message: "Type 'string' is not assignable to type 'number'.",
                  },
                ]
              : []),
            // As TypeScript 7 sends them to a client that reads tags: a hint, tagged.
            {
              range: { start: { line: 1, character: 6 }, end: { line: 1, character: 10 } },
              severity: 4,
              message: "'list' is declared but its value is never read.",
              tags: [1],
            },
            {
              range: { start: { line: 0, character: 13 }, end: { line: 0, character: 19 } },
              severity: 4,
              message: "'number' is deprecated.",
              tags: [2],
            },
          ],
        });
        break;
      case "textDocument/completion": {
        const { position, context } = message.params as {
          position: Position;
          context?: { triggerKind: number; triggerCharacter?: string };
        };
        const trigger = context?.triggerCharacter;
        if (trigger !== undefined && !TRIGGER_CHARACTERS.includes(trigger)) {
          client.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32603, message: `invalid trigger character ${trigger}` },
            }),
          );
        } else {
          answer(completionsAt(position));
        }
        break;
      }
      case "textDocument/hover":
        answer({
          contents: { kind: "markdown", value: "```typescript\nconst list: number[]\n```" },
        });
        break;
      default:
        if (message.id !== undefined) answer(null);
    }
  });
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  server,
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs: [] })),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    const entries: Record<string, unknown[]> = {
      "": [{ name: "apps", path: "apps", type: "folder", size: null }],
      apps: [{ name: "api", path: "apps/api", type: "folder", size: null }],
      "apps/api": [{ name: "src", path: "apps/api/src", type: "folder", size: null }],
      "apps/api/src": [{ name: "main.ts", path: PATH, type: "file", size: TEXT.length }],
    };
    return HttpResponse.json({ branch: "main", path, entries: entries[path] ?? [] });
  }),
  http.get("*/projects/:projectId/repository/file", () =>
    HttpResponse.json({
      branch: "main",
      path: PATH,
      sha: "a".repeat(40),
      commit: HEAD,
      size: TEXT.length,
      encoding: "utf-8",
      content: TEXT,
    }),
  ),
);

const page = `/projects/boutique/editor?path=${encodeURIComponent(PATH)}`;

/** The labels of the completion list shown, in its order. */
const shown = () =>
  [...document.querySelectorAll(".cm-tooltip-autocomplete .cm-completionLabel")].map(
    (label) => label.textContent,
  );

const lastCompletion = () =>
  received.findLast((message) => message.method === "textDocument/completion");

/** Types in the editor, from the end of the file. */
async function typeAtEnd(keys: string) {
  document.querySelector<HTMLElement>(".cm-content")!.focus();
  await userEvent.keyboard(`{Control>}{End}{/Control}${keys}`);
}

const PAID_EVENT = "apps/api/src/events/paid.event.ts";
const PAID_EVENT_TEXT = 'export const paidEvent = defineEvent("order.paid", z.object({}));\n';

/** Whether a message is about the file the tests type in. */
const asksMain = (message: Message) =>
  (message.params as { textDocument: { uri: string } }).textDocument.uri === `${ROOT}${PATH}`;

/** Whether the server has a file open, from what it was told. */
function isOpen(path: string) {
  const last = received.findLast(
    (message) =>
      /^textDocument\/did(?:Open|Close)$/.test(message.method ?? "") &&
      (message.params as { textDocument: { uri: string } }).textDocument.uri === `${ROOT}${path}`,
  );
  return last?.method === "textDocument/didOpen";
}

describe("the language server in the editor", () => {
  it("opens the file under the name of the editor, and marks the errors TypeScript finds", async () => {
    const screen = await renderApp(page);

    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    await expect
      .poll(() => received.map((message) => message.method))
      .toContain("textDocument/didOpen");
    const opened = received.find((message) => message.method === "textDocument/didOpen");
    expect(opened?.params).toEqual({
      textDocument: { uri: `${ROOT}${PATH}`, languageId: "typescript", version: 1, text: TEXT },
    });
    await expect
      .poll(() => document.querySelector(".cm-lintRange-error")?.textContent)
      .toBe("count");
  });

  // An event created from its form, then the workflow it starts, both drafts: the import of the
  // event was underlined in red, and the commit window counted errors the checks never found.
  describe("with the drafts of the other files (K16)", () => {
    const IMPORTING = 'import { paidEvent } from "#src/events/paid.event";\nvoid paidEvent;\n';
    const OTHER = "apps/api/src/other.ts";
    const draftOf = (path: string, kind: string) => ({
      path,
      kind,
      encoding: "utf-8",
      base: HEAD,
      updatedAt: "2026-12-15T09:00:00.000Z",
      savedBy: null,
      stale: false,
      conflicted: false,
    });

    /** main.ts, which imports an event: both are drafts, the event's read once released. */
    function heldEvent() {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      onTestFinished(() => release());
      const main = draftOf(PATH, "modified");
      const event = draftOf(PAID_EVENT, "added");
      worker.use(
        http.get("*/projects/:projectId/repository/tree", ({ request }) => {
          const path = new URL(request.url).searchParams.get("path") ?? "";
          const files = [PATH, OTHER].map((file) => ({
            name: file.slice("apps/api/src/".length),
            path: file,
            type: "file",
            size: 10,
          }));
          const folder = (name: string) => [
            { name: name.split("/").at(-1), path: name, type: "folder", size: null },
          ];
          const entries: Record<string, unknown[]> = {
            "": folder("apps"),
            apps: folder("apps/api"),
            "apps/api": folder("apps/api/src"),
            "apps/api/src": files,
          };
          return HttpResponse.json({ branch: "main", path, entries: entries[path] ?? [] });
        }),
        http.get("*/projects/:projectId/repository/file", ({ request }) =>
          HttpResponse.json({
            branch: "main",
            path: new URL(request.url).searchParams.get("path"),
            sha: "a".repeat(40),
            commit: HEAD,
            size: 20,
            encoding: "utf-8",
            content: "export const other = 1;\n",
          }),
        ),
        http.get("*/projects/:projectId/repository/drafts", () =>
          HttpResponse.json({ branch: "main", head: HEAD, drafts: [main, event] }),
        ),
        http.get("*/projects/:projectId/repository/drafts/file", async ({ request }) => {
          const path = new URL(request.url).searchParams.get("path");
          if (path === PATH) {
            return HttpResponse.json({
              ...main,
              branch: "main",
              baseSha: "a".repeat(40),
              content: IMPORTING,
            });
          }
          if (path !== PAID_EVENT) {
            return HttpResponse.json({ message: "No draft" }, { status: 404 });
          }
          await held;
          return HttpResponse.json({
            ...event,
            branch: "main",
            baseSha: null,
            content: PAID_EVENT_TEXT,
          });
        }),
      );
      return release;
    }

    it("asks the errors again once the server knows the draft a file imports", async () => {
      const release = heldEvent();
      const screen = await renderApp(page);

      // Not read yet: the server finds no such file.
      await expect
        .element(screen.getByRole("button", { name: /^1 erreur TypeScript/ }))
        .toBeVisible();
      release();

      // Nothing typed.
      await expect
        .element(screen.getByRole("button", { name: /erreur TypeScript/ }))
        .not.toBeInTheDocument();
      expect(
        received.filter((message) => message.method === "textDocument/didOpen").at(-1)?.params,
      ).toEqual({
        textDocument: {
          uri: `${ROOT}${PAID_EVENT}`,
          languageId: "typescript",
          version: 1,
          text: PAID_EVENT_TEXT,
        },
      });
    });

    it("counts again the errors of a file left since", async () => {
      const release = heldEvent();
      const screen = await renderApp(page);
      const left = screen.getByRole("treeitem", { name: /^main\.ts.*1 erreur TypeScript/ });
      await expect.element(left).toBeVisible();

      await screen.getByRole("treeitem", { name: "other.ts" }).click();
      await expect.poll(() => isOpen(OTHER)).toBe(true);
      await expect.element(left).toBeVisible();
      release();
      await expect.element(left).not.toBeInTheDocument();
      await expect.element(screen.getByRole("treeitem", { name: /^main\.ts/ })).toBeVisible();
    });
  });

  // An error of TypeScript was only a red line, out of sight at line 87: the status bar said
  // « TypeScript prêt » and the explorer did not mark the file (test of 2026-12-13, J35).
  it("counts the errors of the file in the status bar and on its row, and goes to the first (J35)", async () => {
    const screen = await renderApp(page);

    // The hints (never read, deprecated) are not errors.
    const errors = screen.getByRole("button", {
      name: "1 erreur TypeScript : aller à la première",
    });
    await expect.element(errors).toBeVisible();
    expect(errors.element().textContent?.trim()).toBe("1 erreur");
    await expect
      .element(screen.getByRole("treeitem", { name: "main.ts, 1 erreur TypeScript" }))
      .toBeVisible();
    await expect.element(screen.getByText("Ln 1, Col 1")).toBeVisible();
    await errors.click();
    await expect.element(screen.getByText("Ln 1, Col 7")).toBeVisible();

    // Mended, the file has none: the bar says TypeScript is ready, the row its name alone.
    await userEvent.keyboard("{Control>}a{/Control}const count = 3;");
    await expect.element(errors).not.toBeInTheDocument();
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    await expect
      .element(screen.getByRole("treeitem", { name: "main.ts", exact: true }))
      .toBeVisible();
  });

  // The commit dialog warned of nothing, and the commit went with the error (J35).
  it("names the errors of a file to commit, and says the commit goes anyway (J35)", async () => {
    const draft = {
      path: PATH,
      encoding: "utf-8",
      base: HEAD,
      baseSha: "a".repeat(40),
      updatedAt: "2026-12-13T10:00:00.000Z",
    };
    worker.use(
      http.get("*/projects/:projectId/repository/drafts", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          drafts: [{ ...draft, kind: "modified", stale: false, conflicted: false }],
        }),
      ),
      http.get("*/projects/:projectId/repository/drafts/file", () =>
        HttpResponse.json({ ...draft, branch: "main", content: `${TEXT}// brouillon\n` }),
      ),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("button", { name: /^1 erreur TypeScript/ }))
      .toBeVisible();

    await screen.getByRole("button", { name: "Changements · 1" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    const named = dialog.getByRole("list", { name: "Erreurs TypeScript" });
    await expect.element(named).toHaveTextContent("1 erreur TypeScript dans main.ts");
    await expect
      .element(
        dialog.getByText("Les vérifications du commit les trouveront aussi.", { exact: false }),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Commiter 1 fichier quand même" }))
      .toBeVisible();
    // Left out of the commit, the file is no longer named.
    await dialog.getByRole("checkbox", { name: `Commiter ${PATH}` }).click();
    await expect.element(named).not.toBeInTheDocument();
  });

  // The errors came raw, in English (test of 2026-12-13): the common ones are said in French,
  // what TypeScript said under it.
  it("says a common error of TypeScript in French, what TypeScript said under it", async () => {
    await renderApp(page);
    await expect
      .poll(() => document.querySelector(".cm-lintRange-error")?.textContent)
      .toBe("count");
    await userEvent.hover(document.querySelector<HTMLElement>(".cm-lintRange-error")!);
    await expect
      .poll(() => document.querySelector(".cm-tooltip-lint .cm-diagnostic-error")?.textContent)
      .toBe(
        "Un texte ne va pas où un nombre est attendu.Type 'string' is not assignable to type 'number'.TypeScript",
      );
    expect(document.querySelector(".cm-tooltip-lint .cm-diagnosticOriginal")?.textContent).toBe(
      "Type 'string' is not assignable to type 'number'.",
    );
  });

  it("greys what is never read and strikes what is deprecated, as TypeScript tags them", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();

    // TypeScript 7 tags them only for a client that says it reads the tags.
    const initialize = received.find((message) => message.method === "initialize");
    expect(initialize?.params).toMatchObject({
      capabilities: {
        textDocument: { diagnostic: { tagSupport: { valueSet: [1, 2] } } },
      },
    });
    const unused = () => document.querySelector(".cm-lintRange.cm-unnecessary");
    await expect.poll(() => unused()?.textContent).toBe("list");
    expect(getComputedStyle(unused()!).opacity).toBe("0.5");
    // No wavy line under it: greyed is enough.
    expect(getComputedStyle(unused()!).backgroundImage).toBe("none");
    const deprecated = document.querySelector(".cm-lintRange.cm-deprecated")!;
    expect(deprecated.textContent).toBe("number");
    expect(getComputedStyle(deprecated).textDecorationLine).toBe("line-through");
  });

  it("shows what each completion is, and what was typed of it in colour", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    await typeAtEnd("lis");
    await expect.poll(shown).toEqual(["list"]);

    const item = document.querySelector(".cm-tooltip-autocomplete li")!;
    // A variable: its letter, in the colour of a name of the code.
    const icon = item.querySelector(".cm-completionIcon-variable")!;
    expect(getComputedStyle(icon, "::after").content).toBe('"v"');
    const probe = document.createElement("div");
    probe.style.color = "var(--code-key)";
    document.body.append(probe);
    expect(getComputedStyle(icon).color).toBe(getComputedStyle(probe).color);
    probe.style.color = "var(--selected-border)";
    const typed = item.querySelector(".cm-completionMatchedText")!;
    expect(typed.textContent).toBe("lis");
    expect(getComputedStyle(typed).color).toBe(getComputedStyle(probe).color);
    probe.remove();
  });

  it("opens the file once, with what was typed while TypeScript started", async () => {
    let release: (() => void) | undefined;
    holdInitialize = (answer) => {
      release = answer;
    };
    const screen = await renderApp(page);
    await expect.poll(() => document.querySelector(".cm-content")?.textContent).toContain("list");
    await typeAtEnd("// fin");
    await expect.poll(() => release).toBeDefined();
    release!();
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();

    // A question after it (Ctrl+Space): whatever the editor opened before has reached the server.
    await userEvent.keyboard("{Control>} {/Control}");
    await expect.poll(lastCompletion).toBeDefined();
    const opened = received.filter((message) => message.method === "textDocument/didOpen");
    expect(opened.map((message) => message.params)).toEqual([
      {
        textDocument: {
          uri: `${ROOT}${PATH}`,
          languageId: "typescript",
          version: 1,
          text: `${TEXT}// fin`,
        },
      },
    ]);
  });

  it("asks the errors once TypeScript is ready, however long it took to start", async () => {
    let release: (() => void) | undefined;
    holdInitialize = (answer) => {
      release = answer;
    };
    const screen = await renderApp(page);
    await expect.poll(() => document.querySelector(".cm-content")?.textContent).toContain("list");
    await expect.poll(() => release).toBeDefined();
    // Longer than the editor waits before it first asks the errors (400 ms): asked while TypeScript
    // started, they had no answer, and nothing was sent.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(received.map((message) => message.method)).toEqual(["initialize"]);

    release!();
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();

    // Nothing typed: asked once the file is open, and marked.
    await expect
      .poll(() => document.querySelector(".cm-lintRange-error")?.textContent)
      .toBe("count");
    const methods = received.map((message) => message.method);
    expect(methods.filter((method) => method === "textDocument/diagnostic")).toHaveLength(1);
    expect(methods.indexOf("textDocument/didOpen")).toBeLessThan(
      methods.indexOf("textDocument/diagnostic"),
    );
  });

  it("sends the text once for all that was typed before the next question", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    await expect
      .poll(() => document.querySelector(".cm-lintRange-error")?.textContent)
      .toBe("count");
    received.length = 0;
    await typeAtEnd("{Enter}{Enter}{Enter}");

    // The errors are asked again once the typing stops: the text goes with that question.
    await expect
      .poll(() => received.some((message) => message.method === "textDocument/diagnostic"))
      .toBe(true);
    const changes = received.filter((message) => message.method === "textDocument/didChange");
    expect(changes.map((message) => message.params)).toEqual([
      {
        textDocument: { uri: `${ROOT}${PATH}`, version: 2 },
        contentChanges: [{ text: `${TEXT}\n\n\n` }],
      },
    ]);
  });

  it("completes a name as it is typed: invoked, with no trigger character", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    await typeAtEnd("lis");

    await expect.poll(shown).toEqual(["list"]);
    expect(lastCompletion()?.params?.context).toEqual({ triggerKind: 1 });
  });

  it("completes with what TypeScript proposes, in its order", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    await typeAtEnd("list.");

    await expect.poll(shown).toEqual(["map", "length"]);
    expect(lastCompletion()?.params?.context).toEqual({ triggerKind: 2, triggerCharacter: "." });
    // In the colours of a menu of the console, dark or light: never CodeMirror's light default.
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--popover)";
    probe.style.color = "var(--popover-foreground)";
    document.body.append(probe);
    const tooltip = getComputedStyle(document.querySelector(".cm-tooltip-autocomplete")!);
    expect(tooltip.backgroundColor).toBe(getComputedStyle(probe).backgroundColor);
    expect(tooltip.color).toBe(getComputedStyle(probe).color);
    probe.remove();
    // What was typed reached the server before the question.
    const change = received.findLast((message) => message.method === "textDocument/didChange");
    expect(JSON.stringify(change?.params)).toContain("list.");
  });

  it("writes a completion over the whole range TypeScript gives, moved by what was typed since", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    // CodeMirror completes the word `pa`; TypeScript's range is the whole `file-pa`.
    await typeAtEnd('import "./file-pa');
    await expect.poll(shown).toEqual(["file-pane"]);
    // Typed while the list is shown: the range of the answer grows with it, to `file-pan`.
    await userEvent.keyboard("n");
    await expect.poll(shown).toEqual(["file-pane"]);
    await userEvent.click(document.querySelector(".cm-tooltip-autocomplete li")!);

    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
    await expect.poll(() => view.state.doc.toString()).toBe(`${TEXT}import "./file-pane`);
  });

  // A completion picked in the locked code, and its save after the merge, are the unit test's
  // (« writes no completion picked in a locked editor »): the list closes as the focus leaves the
  // code for « Fusionner ».
  it("offers no completion while « Fusionner » runs; the merge lands", async () => {
    // A draft the branch went past, whose merge waits for the test.
    const DRAFTED = { base: HEAD, baseSha: "a".repeat(40), updatedAt: "2026-11-25T10:00:00.000Z" };
    const draft = { stored: `${TEXT}// brouillon\n`, stale: true };
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    worker.use(
      http.get("*/projects/:projectId/repository/drafts", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          drafts: [
            { path: PATH, kind: "modified", ...DRAFTED, stale: draft.stale, conflicted: false },
          ],
        }),
      ),
      http.get("*/projects/:projectId/repository/drafts/file", () =>
        HttpResponse.json({ branch: "main", path: PATH, content: draft.stored, ...DRAFTED }),
      ),
      http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
        const body = (await request.json()) as { content: string };
        // What a test before this one typed, and its pane saved as it went, is not this draft.
        if (body.content.includes("// brouillon")) draft.stored = body.content;
        return HttpResponse.json({ branch: "main", path: PATH, content: body.content, ...DRAFTED });
      }),
      http.post("*/projects/:projectId/repository/drafts/merge", async () => {
        await held;
        draft.stored = `${draft.stored}// merged\n`;
        draft.stale = false;
        return HttpResponse.json({
          conflicts: 0,
          deleted: false,
          draft: {
            branch: "main",
            path: PATH,
            content: draft.stored,
            ...DRAFTED,
            base: "b".repeat(40),
          },
        });
      }),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    await screen.getByRole("button", { name: "Fusionner" }).click();
    const content = document.querySelector<HTMLElement>(".cm-content")!;
    await expect.poll(() => content.getAttribute("aria-readonly")).toBe("true");

    // Back in the code, Ctrl+Space: no list whose pick would write in the locked code.
    received.length = 0;
    await typeAtEnd("{Control>} {/Control}");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(shown()).toEqual([]);
    expect(lastCompletion()).toBeUndefined();

    release();
    await expect
      .element(screen.getByText("Fusionné sans conflit avec le code de la branche."))
      .toBeVisible();
    expect(draft.stored).toBe(`${TEXT}// brouillon\n// merged\n`);
    await expect.poll(() => content.textContent).toContain("// merged");
  });

  it("says when the branch is not installed yet, and offers to connect again", async () => {
    closeWith = 4409;
    const screen = await renderApp(page);
    await expect
      .element(
        screen.getByText(
          "TypeScript attend l'installation de la branche : lancez ses vérifications.",
        ),
      )
      .toBeVisible();
    closeWith = undefined;
    await screen.getByRole("button", { name: "Reconnecter" }).click();
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
  });
});

describe("the pieces of the language server", () => {
  it("counts positions as the protocol does: lines from 0, characters in UTF-16", () => {
    const doc = Text.of(["const é = 1;", "🎉 x"]);
    expect(positionOf(doc, 0)).toEqual({ line: 0, character: 0 });
    expect(positionOf(doc, doc.line(2).from + 3)).toEqual({ line: 1, character: 3 });
    expect(offsetOf(doc, { line: 1, character: 3 })).toBe(doc.line(2).from + 3);
    // Past the end of a line, or of the document: its end.
    expect(offsetOf(doc, { line: 0, character: 99 })).toBe(doc.line(1).to);
    expect(offsetOf(doc, { line: 9, character: 0 })).toBe(doc.length);
  });

  it("shows a hover as text, its code in blocks, never as HTML", () => {
    const dom = hoverDom("```typescript\nconst x: number\n```\n<img src=x onerror=alert(1)>");
    expect(dom.querySelector("pre")?.textContent).toBe("const x: number");
    expect(dom.querySelector("img")).toBeNull();
    expect(dom.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("colours the code of a hover as the editor does, and reads the Markdown of its text", () => {
    const dom = hoverDom(
      "```typescript\nfunction old(): number\n```\n\n\n*@deprecated* — use `next` **now**,\nor _later_.",
    );
    document.body.append(dom);
    onTestFinished(() => dom.remove());
    const pre = dom.querySelector("pre")!;
    expect(pre.textContent).toBe("function old(): number");
    // `function` is a keyword, drawn in the colour the editor gives it.
    const keyword = [...pre.querySelectorAll("span")].find(
      (span) => span.textContent === "function",
    );
    expect(keyword?.style.color).toBe("var(--code-literal)");
    const paragraph = dom.querySelector("p")!;
    expect(paragraph.textContent).toBe("@deprecated — use next now, or later.");
    expect(paragraph.querySelector("em")?.textContent).toBe("@deprecated");
    expect(paragraph.querySelector("code")?.textContent).toBe("next");
    expect(paragraph.querySelector("strong")?.textContent).toBe("now");
  });

  it("opens nothing for an editor left before TypeScript was ready", async () => {
    let ready!: () => void;
    const notified: string[] = [];
    const client = {
      status: "connecting",
      ready: new Promise<void>((resolve) => {
        ready = resolve;
      }),
      notify: (method: string) => {
        notified.push(method);
      },
      request: () => new Promise(() => {}),
    } as unknown as LanguageServerClient;
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: TEXT,
        extensions: languageServer(client, PATH, "typescript"),
      }),
    });

    // Another file, or another server, before `initialize` is answered: it would never close it.
    view.destroy();
    ready();
    await client.ready;
    await Promise.resolve();
    expect(notified).toEqual([]);
  });

  it("writes no completion picked in a locked editor; a text set from outside still lands", async () => {
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: "co",
        selection: { anchor: 2 },
        extensions: [
          lockOf(true),
          autocompletion({ override: [() => ({ from: 0, options: [{ label: "count" }] })] }),
        ],
      }),
    });
    view.focus();
    // Ctrl+Space opens a list whatever the lock: a click on its option is applied on mousedown.
    startCompletion(view);
    await expect.poll(shown).toEqual(["count"]);
    await userEvent.click(document.querySelector(".cm-tooltip-autocomplete li")!);
    expect(view.state.doc.toString()).toBe("co");
    view.dispatch({ changes: { from: 2, insert: "unt" } });
    expect(view.state.doc.toString()).toBe("count");
    view.destroy();
  });

  it("tells the closes of the executor apart", () => {
    expect(statusOfClose(4409)).toBe("not-installed");
    expect(statusOfClose(4429)).toBe("busy");
    expect(statusOfClose(4408)).toBe("closed");
    expect(statusOfClose(4503)).toBe("unavailable");
    expect(statusOfClose(1006)).toBe("unavailable");
  });

  it("answers the requests of the server: no settings of its own", async () => {
    const sent: string[] = [];
    const fake = new EventTarget() as EventTarget & {
      readyState: number;
      send(text: string): void;
      close(): void;
    };
    fake.readyState = WebSocket.OPEN;
    fake.send = (text) => sent.push(text);
    fake.close = () => {};
    const client = new LanguageServerClient("ws://x", () => fake as unknown as WebSocket);
    fake.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "workspace/configuration",
          params: { items: [{}, {}] },
        }),
      }),
    );
    expect(JSON.parse(sent.at(-1)!)).toEqual({ jsonrpc: "2.0", id: 7, result: [null, null] });
    void client;
    void worker;
  });

  it("cancels a question no longer needed: the server is told, its late answer is dropped", async () => {
    const sent: Message[] = [];
    const fake = new EventTarget() as EventTarget & {
      readyState: number;
      send(text: string): void;
      close(): void;
    };
    fake.readyState = WebSocket.OPEN;
    fake.send = (text) => sent.push(JSON.parse(text) as Message);
    fake.close = () => {};
    const client = new LanguageServerClient("ws://x", () => fake as unknown as WebSocket);
    const answer = (message: object) =>
      fake.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify({ jsonrpc: "2.0", ...message }) }),
      );
    // Where a question stands once what is already due has run: answered, rejected, or waiting.
    const now = (question: Promise<unknown>) =>
      Promise.race([
        question.then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        ),
        new Promise((resolve) => setTimeout(() => resolve("waiting"), 0)),
      ]);
    const params = { textDocument: { uri: `${ROOT}${PATH}` }, position: { line: 1, character: 8 } };

    const controller = new AbortController();
    const question = client.request("textDocument/completion", params, controller.signal);
    const id = sent[0]?.id;
    expect(id).toEqual(expect.any(Number));
    controller.abort();
    // Rejected at once: it waits neither for an answer nor for the timeout.
    const given = await now(question);
    expect(given).toEqual({ error: expect.any(DOMException) });
    expect(given).toHaveProperty("error.name", "AbortError");
    expect(sent.slice(1)).toEqual([{ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } }]);

    // Its late answers, while another question waits: TypeScript 7 answers a cancelled question
    // with -32800, and a result may have crossed the cancellation.
    const hover = client.request("textDocument/hover", params);
    const other = sent.at(-1)?.id;
    const thrown: unknown[] = [];
    const onError = (event: ErrorEvent) => thrown.push(event.error);
    window.addEventListener("error", onError);
    onTestFinished(() => window.removeEventListener("error", onError));
    answer({ id, error: { code: -32800, message: "Request cancelled" } });
    answer({ id, result: { isIncomplete: false, items: [{ label: "length" }] } });
    expect(thrown).toEqual([]);
    expect(await now(hover)).toBe("waiting");
    answer({ id: other, result: { contents: "const list: number[]" } });
    expect(await now(hover)).toEqual({ result: { contents: "const list: number[]" } });

    // A question given up before it is asked is not sent.
    const count = sent.length;
    const late = await now(client.request("textDocument/completion", params, AbortSignal.abort()));
    expect(late).toEqual({ error: expect.any(DOMException) });
    expect(late).toHaveProperty("error.name", "AbortError");
    expect(sent).toHaveLength(count);
  });
});
