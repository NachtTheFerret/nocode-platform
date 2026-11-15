import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { type Diagnostic, linter } from "@codemirror/lint";
import type { EditorState, Extension, Text } from "@codemirror/state";
import { EditorView, hoverTooltip, ViewPlugin, type ViewUpdate } from "@codemirror/view";

import { type LanguageServerClient, ROOT } from "#src/lib/language-server";

// The language server in CodeMirror (ADR 0019): the file sent as it is typed, completion, the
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

const SEVERITIES = ["error", "error", "warning", "info", "hint"] as const;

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
 * sent again on each change before any question, closed when the editor leaves it.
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
      private sent: string;
      private opened = false;

      constructor(private readonly view: EditorView) {
        this.sent = view.state.doc.toString();
        void client.ready.then(
          () => {
            this.opened = true;
            client.notify("textDocument/didOpen", {
              textDocument: { uri, languageId, version: this.version, text: this.sent },
            });
          },
          () => {},
        );
      }

      /** Sends what changed since: before each question, so that it is about this text. */
      flush(state: EditorState = this.view.state) {
        const text = state.doc.toString();
        if (!this.opened || text === this.sent) return;
        this.version += 1;
        this.sent = text;
        client.notify("textDocument/didChange", {
          textDocument: { uri, version: this.version },
          contentChanges: [{ text }],
        });
      }

      update(update: ViewUpdate) {
        if (update.docChanged) this.flush(update.state);
      }

      destroy() {
        if (this.opened) client.notify("textDocument/didClose", document);
      }
    },
  );

  const ask = <T>(view: EditorView, method: string, params: object) => {
    view.plugin(sync)?.flush();
    return client.request<T>(method, { ...document, ...params });
  };

  const complete = async (context: CompletionContext): Promise<CompletionResult | null> => {
    const word = context.matchBefore(/[\w$]*/);
    const before = context.state.sliceDoc(context.pos - 1, context.pos);
    if (!context.explicit && word?.from === word?.to && !/[.'"/@<]/.test(before)) return null;
    const view = context.view;
    if (!view || client.status !== "ready") return null;
    let answer: CompletionItem[] | { items: CompletionItem[] } | null;
    try {
      answer = await ask(view, "textDocument/completion", {
        position: positionOf(context.state.doc, context.pos),
        context: { triggerKind: context.explicit ? 1 : 2, triggerCharacter: before },
      });
    } catch {
      return null;
    }
    const items = (Array.isArray(answer) ? answer : (answer?.items ?? [])).toSorted((a, b) =>
      (a.sortText ?? a.label).localeCompare(b.sortText ?? b.label),
    );
    const options: Completion[] = items.map((item, index) => ({
      label: item.label,
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.kind && KINDS[item.kind] ? { type: KINDS[item.kind] } : {}),
      apply: item.textEdit?.newText ?? item.insertText ?? item.label,
      // The order of TypeScript, which knows what fits here.
      boost: -Math.min(99, index),
    }));
    return { from: word?.from ?? context.pos, options, validFor: /^[\w$]*$/ };
  };

  const diagnose = async (view: EditorView): Promise<Diagnostic[]> => {
    if (client.status !== "ready") return [];
    let report: { kind: string; items?: { range: Range; severity?: number; message: string }[] };
    try {
      report = await ask(view, "textDocument/diagnostic", {});
    } catch {
      return [];
    }
    const doc = view.state.doc;
    return (report.items ?? []).map((item) => {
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
    if (client.status !== "ready") return null;
    let answer: Hover | null;
    try {
      answer = await ask(view, "textDocument/hover", { position: positionOf(view.state.doc, pos) });
    } catch {
      return null;
    }
    const markdown = answer ? markdownOf(answer.contents).trim() : "";
    if (markdown === "") return null;
    return { pos, above: true, create: () => ({ dom: hoverDom(markdown) }) };
  });

  return [
    sync,
    autocompletion({ override: [complete], icons: false }),
    linter(diagnose, { delay: 400 }),
    hover,
    EditorView.theme({
      ".cm-lsp-hover": { maxWidth: "36rem", padding: "0.25rem 0.5rem" },
      ".cm-lsp-hover pre": { margin: "0.25rem 0", whiteSpace: "pre-wrap" },
      ".cm-lsp-hover p": { margin: "0.25rem 0" },
    }),
  ];
}
