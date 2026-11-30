import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  insertCompletionText,
  pickedCompletion,
} from "@codemirror/autocomplete";
import { type Diagnostic, forceLinting, linter } from "@codemirror/lint";
import { type Extension, StateEffect, type Text } from "@codemirror/state";
import { type EditorView, hoverTooltip, ViewPlugin, type ViewUpdate } from "@codemirror/view";

import { type LanguageServerClient, ROOT } from "#src/lib/language-server";

// The language server in CodeMirror (ADR 0019): the file sent before each question, completion, the
// errors of TypeScript as the project's own `tsc` finds them, and what a name is on hover.

type Position = { line: number; character: number };
type Range = { start: Position; end: Position };

/** A position of the language server: a line, and a character in UTF-16, as CodeMirror counts. */
export function positionOf(doc: Text, offset: number): Position {
  const line = doc.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
}

export function offsetOf(doc: Text, { line, character }: Position) {
  if (line >= doc.lines) return doc.length;
  const at = doc.line(line + 1);
  return Math.min(at.from + character, at.to);
}

/** The kind of a completion, as the protocol numbers it, in the words of CodeMirror. */
const KINDS: Record<number, string> = {
  2: "method",
  3: "function",
  4: "function",
  5: "property",
  6: "variable",
  7: "class",
  8: "interface",
  9: "namespace",
  10: "property",
  12: "constant",
  13: "enum",
  14: "keyword",
  20: "enum",
  21: "constant",
  22: "class",
  25: "type",
};

type CompletionItem = {
  label: string;
  kind?: number;
  detail?: string;
  sortText?: string;
  insertText?: string;
  textEdit?: { newText: string; range?: Range; insert?: Range };
};

type Hover = { contents: string | { value: string } | (string | { value: string })[] };

type DiagnosticReport = {
  kind: string;
  items?: { range: Range; severity?: number; message: string }[];
};

const SEVERITIES = ["error", "error", "warning", "info", "hint"] as const;

/**
 * The file opened in the language server. Its errors, asked 400 ms after the editor was made, got
 * no answer while the server started (a `tsc --lsp` takes seconds): they are asked again then.
 */
const fileOpened = StateEffect.define<null>();

/**
 * The characters a completion is asked after as soon as they are typed, and said with: some of
 * those TypeScript declares as its trigger characters (. " ' ` / @ < # space *). It refuses any
 * other character, so a completion asked as a name is typed, or by Ctrl+Space, is invoked, with
 * none.
 */
const TRIGGER = /^[.'"/@<]$/;

/**
 * What picking an item writes: the text of its edit over the whole range the server gave, which
 * may start before the word CodeMirror completes (`file-pa` in `./file-pa`, where CodeMirror
 * completes `pa`), as moved by what was typed since the question; or its text over the word.
 */
function applyOf(
  item: CompletionItem,
  asked: Text,
  word: number,
  pos: number,
): Completion["apply"] {
  const edit = item.textEdit;
  const range = edit?.range ?? edit?.insert;
  if (!edit || !range) return edit?.newText ?? item.insertText ?? item.label;
  const start = offsetOf(asked, range.start);
  const end = offsetOf(asked, range.end);
  return (view, completion, from, to) => {
    // CodeMirror maps the word and the cursor through what was typed: the range moves with them.
    const at = Math.max(0, start + (from - word));
    const until = Math.min(view.state.doc.length, Math.max(at, end + (to - pos)));
    view.dispatch({
      ...insertCompletionText(view.state, edit.newText, at, until),
      annotations: pickedCompletion.of(completion),
    });
  };
}

/** What a hover says, its code in blocks of its own, as text: never HTML of the server. */
export function hoverDom(markdown: string) {
  const dom = document.createElement("div");
  dom.className = "cm-lsp-hover";
  const parts = markdown.split(/```[a-z]*\n?/);
  parts.forEach((part, index) => {
    const text = part.trim();
    if (text === "") return;
    const element = document.createElement(index % 2 === 1 ? "pre" : "p");
    element.textContent = text;
    dom.append(element);
  });
  return dom;
}

function markdownOf(contents: Hover["contents"]): string {
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents)) return contents.map(markdownOf).join("\n\n");
  return contents.value;
}

/**
 * The language server for one file of the editor: opened when the editor shows it, its text
 * sent again before a question when it changed, closed when the editor leaves it.
 */
export function languageServer(
  client: LanguageServerClient,
  path: string,
  languageId: "typescript" | "typescriptreact" | "javascript" | "javascriptreact",
): Extension {
  const uri = `${ROOT}${path}`;
  const document = { textDocument: { uri } };

  const sync = ViewPlugin.fromClass(
    class {
      private version = 1;
      private opened = false;
      /** Left by the editor (another file, another server): it opens nothing any more. */
      private destroyed = false;
      /** Typed since the text was last sent: it is sent again before the next question only. */
      private dirty = false;

      constructor(private readonly view: EditorView) {
        void client.ready.then(
          () => {
            if (this.destroyed) return;
            this.opened = true;
            this.dirty = false;
            // The text as it is now: what was typed while the server started is in it.
            client.notify("textDocument/didOpen", {
              textDocument: {
                uri,
                languageId,
                version: this.version,
                text: this.view.state.doc.toString(),
              },
            });
            // A lint once it is opened, run at once rather than after the delay: CodeMirror forces
            // only one that is due, and the first one may have run already.
            this.view.dispatch({ effects: fileOpened.of(null) });
            forceLinting(this.view);
          },
          () => {},
        );
      }

      /** Sends the text if it changed since: before each question, so that it is about it. */
      flush() {
        if (!this.opened || !this.dirty) return;
        this.dirty = false;
        this.version += 1;
        client.notify("textDocument/didChange", {
          textDocument: { uri, version: this.version },
          contentChanges: [{ text: this.view.state.doc.toString() }],
        });
      }

      update(update: ViewUpdate) {
        if (update.docChanged) this.dirty = true;
      }

      destroy() {
        this.destroyed = true;
        if (this.opened) client.notify("textDocument/didClose", document);
      }
    },
  );

  /**
   * A question about the file, its text sent first if it changed: no answer (`undefined`) while
   * the server is not ready, nor when it fails or does not answer in time.
   */
  const ask = async <T>(view: EditorView, method: string, params: object) => {
    if (client.status !== "ready") return undefined;
    try {
      view.plugin(sync)?.flush();
      return await client.request<T>(method, { ...document, ...params });
    } catch {
      return undefined;
    }
  };

  const complete = async (context: CompletionContext): Promise<CompletionResult | null> => {
    // Read only (a protected branch, a merge on its way): no list whose pick it would refuse.
    if (context.state.readOnly) return null;
    const word = context.matchBefore(/[\w$]*/)?.from ?? context.pos;
    const before = context.state.sliceDoc(context.pos - 1, context.pos);
    const triggered = !context.explicit && TRIGGER.test(before);
    if (!context.explicit && word === context.pos && !triggered) return null;
    const view = context.view;
    if (!view) return null;
    const asked = context.state.doc;
    const answer = await ask<CompletionItem[] | { items: CompletionItem[] } | null>(
      view,
      "textDocument/completion",
      {
        position: positionOf(asked, context.pos),
        context: triggered ? { triggerKind: 2, triggerCharacter: before } : { triggerKind: 1 },
      },
    );
    if (answer === undefined) return null;
    const items = (Array.isArray(answer) ? answer : (answer?.items ?? [])).toSorted((a, b) =>
      (a.sortText ?? a.label).localeCompare(b.sortText ?? b.label),
    );
    const options: Completion[] = items.map((item, index) => ({
      label: item.label,
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.kind && KINDS[item.kind] ? { type: KINDS[item.kind] } : {}),
      apply: applyOf(item, asked, word, context.pos),
      // The order of TypeScript, which knows what fits here.
      boost: -Math.min(99, index),
    }));
    return { from: word, options, validFor: /^[\w$]*$/ };
  };

  const diagnose = async (view: EditorView): Promise<Diagnostic[]> => {
    const report = await ask<DiagnosticReport | null>(view, "textDocument/diagnostic", {});
    const doc = view.state.doc;
    return (report?.items ?? []).map((item) => {
      const from = offsetOf(doc, item.range.start);
      return {
        from,
        to: Math.max(from, offsetOf(doc, item.range.end)),
        severity: SEVERITIES[item.severity ?? 1] ?? "error",
        message: item.message,
        source: "TypeScript",
      };
    });
  };

  const hover = hoverTooltip(async (view, pos) => {
    const answer = await ask<Hover | null>(view, "textDocument/hover", {
      position: positionOf(view.state.doc, pos),
    });
    const markdown = answer ? markdownOf(answer.contents).trim() : "";
    if (markdown === "") return null;
    return { pos, above: true, create: () => ({ dom: hoverDom(markdown) }) };
  });

  // Its look (`.cm-lsp-hover`) is in the theme of the editor: one style for every file.
  return [
    sync,
    autocompletion({ override: [complete], icons: false }),
    linter(diagnose, {
      delay: 400,
      needsRefresh: (update) =>
        update.transactions.some((transaction) =>
          transaction.effects.some((effect) => effect.is(fileOpened)),
        ),
    }),
    hover,
  ];
}
