import "./styles.css";
import { Text } from "@codemirror/state";
import { HttpResponse, http, ws } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { hoverDom, offsetOf, positionOf } from "#src/components/language-server";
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

type Message = { id?: number; method?: string; params?: Record<string, unknown> };

/** What the fake server received, and whether it closes as the executor does when not installed. */
const received: Message[] = [];
let closeWith: number | undefined;

/**
 * A language server as the project's TypeScript answers: a type error on the first line, the
 * members of an array, what a name is.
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
      case "initialize":
        answer({ capabilities: { completionProvider: {}, hoverProvider: true } });
        break;
      case "textDocument/diagnostic":
        answer({
          kind: "full",
          items: [
            {
              range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
              severity: 1,
              message: "Type 'string' is not assignable to type 'number'.",
            },
          ],
        });
        break;
      case "textDocument/completion":
        answer({
          items: [
            { label: "map", kind: 2, sortText: "11", detail: "(method) Array<number>.map" },
            { label: "length", kind: 10, sortText: "11", detail: "(property) length: number" },
          ],
        });
        break;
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

describe("the language server in the editor", () => {
  it("opens the file under the name of the editor, and marks the errors TypeScript finds", async () => {
    received.length = 0;
    closeWith = undefined;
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

  it("completes with what TypeScript proposes, in its order", async () => {
    received.length = 0;
    closeWith = undefined;
    const screen = await renderApp(page);
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    const content = document.querySelector<HTMLElement>(".cm-content")!;
    content.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}list.");

    await expect
      .poll(() =>
        [...document.querySelectorAll(".cm-tooltip-autocomplete li")].map((item) =>
          item.textContent?.replace(/\(.*$/, ""),
        ),
      )
      .toEqual(["map", "length"]);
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
});
