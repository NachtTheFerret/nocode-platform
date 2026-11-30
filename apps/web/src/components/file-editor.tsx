import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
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
import { type FramedOutline, setOutline, stepFrames } from "#src/components/step-frames";
import type { FileLanguage } from "#src/lib/files";
import type { LanguageServerClient } from "#src/lib/language-server";

/** The language server of a file: its client, the path it names it by, its language. */
interface FileLanguageServer {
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

/**
 * Read only or not: no key changes the text, nor a completion picked. CodeMirror itself sets
 * aria-readonly from the read only facet, so a screen reader is told. A text set from outside (put
 * back as read, merged) still lands.
 */
export const lockOf = (readOnly: boolean): Extension => [
  EditorState.readOnly.of(readOnly),
  // The read only facet stops the commands, not a completion clicked in its list: CodeMirror
  // applies it on mousedown, without a look at it.
  readOnly
    ? EditorState.transactionFilter.of((transaction) =>
        transaction.docChanged && transaction.isUserEvent("input.complete") ? [] : transaction,
      )
    : [],
];

/** The editor takes the height of its pane, and scrolls inside it. */
const filling = EditorView.theme({
  "&": { height: "100%", maxHeight: "none" },
  ".cm-scroller": { overflow: "auto" },
});

export interface FileEditorHandle {
  search: () => void;
  focus: () => void;
  /** The text the editor holds now. */
  text: () => string;
  /**
   * Puts a text in place of the editor's, as one change of what differs: a visual edit, which
   * Ctrl Z takes back as it does typing.
   */
  replace: (text: string) => void;
  /** Puts the caret at the start of a line, in the middle of the view. */
  goTo: (line: number) => void;
  /** Measures the editor again: it was hidden, and draws only the lines it thought it showed. */
  measure: () => void;
}

export interface Cursor {
  line: number;
  column: number;
}

/** The editor of one file: the pane that holds it mounts another for another file. */
export default function FileEditor({
  text,
  language,
  readOnly,
  labelledBy,
  languageServer,
  outline,
  onChange,
  onCursor,
  onReady,
}: {
  text: string;
  language: FileLanguage;
  readOnly: boolean;
  /** The id of what names the file: a screen reader names the editor by it. */
  labelledBy: string;
  /** Completion, errors and hover from the project's TypeScript; none for other files. */
  languageServer?: FileLanguageServer | undefined;
  /** The outline of the workflow the file declares: its steps are framed in the code. */
  outline?: FramedOutline | undefined;
  onChange: (text: string) => void;
  onCursor: (cursor: Cursor) => void;
  onReady: (handle: FileEditorHandle) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // The language server goes in a compartment: another client (a reconnection) takes its place
  // without losing the history of the file.
  const server = useRef(new Compartment());
  // Read only in a compartment too: a merge on its way locks the code a moment, then frees it.
  const lock = useRef(new Compartment());
  // The history too: a text set from outside starts it afresh.
  const past = useRef(new Compartment());
  /** The client and path the compartment holds: the state is made with those of the mount. */
  const configured = useRef<{
    client: LanguageServerClient | undefined;
    path: string | undefined;
  }>({ client: undefined, path: undefined });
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
        lock.current.of(lockOf(options.readOnly)),
        FRENCH,
        lineNumbers(),
        foldGutter({
          markerDOM: (open) => {
            const marker = document.createElement("span");
            marker.textContent = open ? "▾" : "▸";
            return marker;
          },
        }),
        past.current.of(history()),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        languageOf(options.language),
        server.current.of(serverOf(options.languageServer)),
        syntaxHighlighting(highlight),
        stepFrames(),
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
        EditorView.contentAttributes.of({ "aria-labelledby": options.labelledBy }),
      ],
    });
  };

  // One editor for the life of the pane, which is that of its file.
  useLayoutEffect(() => {
    const editor = new EditorView({ parent: host.current!, state: stateFor(latest.current.text) });
    view.current = editor;
    configured.current = {
      client: latest.current.languageServer?.client,
      path: latest.current.languageServer?.path,
    };
    latest.current.onReady({
      search: () => openSearchPanel(editor),
      focus: () => editor.focus(),
      text: () => editor.state.doc.toString(),
      replace: (next) => {
        const current = editor.state.doc.toString();
        if (current === next) return;
        let start = 0;
        while (start < current.length && start < next.length && current[start] === next[start]) {
          start += 1;
        }
        let end = 0;
        while (
          end < current.length - start &&
          end < next.length - start &&
          current[current.length - 1 - end] === next[next.length - 1 - end]
        ) {
          end += 1;
        }
        editor.dispatch({
          changes: {
            from: start,
            to: current.length - end,
            insert: next.slice(start, next.length - end),
          },
          // A step of its own in the history: Ctrl Z takes back the edit, not the typing before.
          annotations: isolateHistory.of("full"),
          userEvent: "input.visual",
        });
      },
      measure: () => editor.requestMeasure(),
      goTo: (line) => {
        const { doc } = editor.state;
        const target = doc.line(Math.min(Math.max(1, line), doc.lines));
        editor.dispatch({
          selection: { anchor: target.from },
          effects: EditorView.scrollIntoView(target.from, { y: "center" }),
        });
        editor.focus();
      },
    });
    latest.current.onCursor({ line: 1, column: 1 });
    return () => editor.destroy();
  }, []);

  // Its text set from outside (put back as read, merged): the editor follows, and its history
  // starts afresh. The steps before it were made in a text the draft no longer holds: Ctrl Z would
  // bring that text back (the merge taken back), or write it once more over the new one.
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const current = editor.state.doc.toString();
    if (current === text) return;
    editor.dispatch({
      changes: { from: 0, to: current.length, insert: text },
      effects: past.current.reconfigure([]),
    });
    editor.dispatch({ effects: past.current.reconfigure(history()) });
  }, [text]);

  // Read only from now on, or no longer. In the commit that says it: once the pane locks the code,
  // no key gets in before the lock. A text set from outside still lands.
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.readOnly === readOnly) return;
    editor.dispatch({ effects: lock.current.reconfigure(lockOf(readOnly)) });
  }, [readOnly]);

  // The outline read again from the text: after the text, so that it is read in the one it shows.
  useEffect(() => {
    view.current?.dispatch({ effects: setOutline.of(outline) });
  }, [outline]);

  // Another client of the language server, or none: the file takes it as it is. Not the one the
  // state was made with: a second one would open the file twice in the server.
  const client = languageServer?.client;
  const path = languageServer?.path;
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    if (configured.current.client === client && configured.current.path === path) return;
    configured.current = { client, path };
    editor.dispatch({
      effects: server.current.reconfigure(serverOf(latest.current.languageServer)),
    });
  }, [client, path]);

  return <div ref={host} className="h-full min-h-0" />;
}
