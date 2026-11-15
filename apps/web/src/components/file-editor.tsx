import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { useEffect, useLayoutEffect, useRef } from "react";

import { FRENCH, highlight, theme } from "#src/components/codemirror-look";
import { languageServer as languageServerOf } from "#src/components/language-server";
import type { FileLanguage } from "#src/lib/files";
import type { LanguageServerClient } from "#src/lib/language-server";

/** The language server of a file: its client, the path it names it by, its language. */
export interface FileLanguageServer {
  client: LanguageServerClient;
  path: string;
  languageId: "typescript" | "typescriptreact" | "javascript" | "javascriptreact";
}

function serverOf(server: FileLanguageServer | undefined): Extension {
  return server ? languageServerOf(server.client, server.path, server.languageId) : [];
}

// CodeMirror 6 for the files of a repository: loaded with the editor's page only.

function languageOf(language: FileLanguage): Extension {
  switch (language) {
    case "typescript":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ typescript: true, jsx: true });
    case "javascript":
      return javascript();
    case "jsx":
      return javascript({ jsx: true });
    case "json":
      return json();
    case "text":
      return [];
  }
}

/** The editor takes the height of its pane, and scrolls inside it. */
const filling = EditorView.theme({
  "&": { height: "100%", maxHeight: "none" },
  ".cm-scroller": { overflow: "auto" },
});

export interface FileEditorHandle {
  search: () => void;
  focus: () => void;
}

export interface Cursor {
  line: number;
  column: number;
}

export default function FileEditor({
  fileKey,
  text,
  language,
  readOnly,
  labelledBy,
  languageServer,
  onChange,
  onCursor,
  onReady,
}: {
  /** Which file it shows: another key, another document, with its own history. */
  fileKey: string;
  text: string;
  language: FileLanguage;
  readOnly: boolean;
  /** The id of what names the file: a screen reader names the editor by it. */
  labelledBy: string;
  /** Completion, errors and hover from the project's TypeScript; none for other files. */
  languageServer?: FileLanguageServer | undefined;
  onChange: (text: string) => void;
  onCursor: (cursor: Cursor) => void;
  onReady: (handle: FileEditorHandle) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  /** The state each file was left in: its history and its caret, when the viewer comes back. */
  const states = useRef(new Map<string, EditorState>());
  const shown = useRef(fileKey);
  // The language server goes in a compartment: another client (a reconnection) takes its place
  // without losing the history of the file.
  const server = useRef(new Compartment());
  const latest = useRef({
    text,
    language,
    readOnly,
    labelledBy,
    languageServer,
    onChange,
    onCursor,
    onReady,
  });
  useEffect(() => {
    latest.current = {
      text,
      language,
      readOnly,
      labelledBy,
      languageServer,
      onChange,
      onCursor,
      onReady,
    };
  });

  const stateFor = (doc: string) => {
    const options = latest.current;
    return EditorState.create({
      doc,
      extensions: [
        EditorState.readOnly.of(options.readOnly),
        FRENCH,
        lineNumbers(),
        foldGutter({
          markerDOM: (open) => {
            const marker = document.createElement("span");
            marker.textContent = open ? "▾" : "▸";
            return marker;
          },
        }),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        languageOf(options.language),
        server.current.of(serverOf(options.languageServer)),
        syntaxHighlighting(highlight),
        search({ top: true }),
        // Tab leaves the editor, as it leaves any field: no keyboard trap.
        keymap.of([...searchKeymap, ...historyKeymap, ...foldKeymap, ...defaultKeymap]),
        theme,
        filling,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            latest.current.onChange(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            latest.current.onCursor({ line: line.number, column: head - line.from + 1 });
          }
        }),
        EditorView.contentAttributes.of({
          "aria-labelledby": options.labelledBy,
          ...(options.readOnly ? { "aria-readonly": "true" } : {}),
        }),
      ],
    });
  };

  // One editor for the life of the pane: another file swaps its state, never the editor.
  useLayoutEffect(() => {
    const editor = new EditorView({ parent: host.current!, state: stateFor(latest.current.text) });
    view.current = editor;
    latest.current.onReady({
      search: () => openSearchPanel(editor),
      focus: () => editor.focus(),
    });
    latest.current.onCursor({ line: 1, column: 1 });
    return () => editor.destroy();
  }, []);

  // Another file: the state it was left in, if its text is still that one, or a new one.
  useEffect(() => {
    const editor = view.current;
    if (!editor || shown.current === fileKey) return;
    states.current.set(shown.current, editor.state);
    shown.current = fileKey;
    // Read through `latest`, set before this effect: the text goes with the key.
    const { text: doc } = latest.current;
    const kept = states.current.get(fileKey);
    editor.setState(kept && kept.doc.toString() === doc ? kept : stateFor(doc));
    const head = editor.state.selection.main.head;
    const line = editor.state.doc.lineAt(head);
    latest.current.onCursor({ line: line.number, column: head - line.from + 1 });
  }, [fileKey]);

  // The same file, its text set from outside (put back as it was read): the editor follows.
  useEffect(() => {
    const editor = view.current;
    if (!editor || shown.current !== fileKey) return;
    const current = editor.state.doc.toString();
    if (current !== text) {
      editor.dispatch({ changes: { from: 0, to: current.length, insert: text } });
    }
  }, [text, fileKey]);

  // Another client of the language server, or none: the file takes it as it is.
  const client = languageServer?.client;
  const path = languageServer?.path;
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch({
      effects: server.current.reconfigure(serverOf(latest.current.languageServer)),
    });
  }, [client, path]);

  return <div ref={host} className="h-full min-h-0" />;
}
