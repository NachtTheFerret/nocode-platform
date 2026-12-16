import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { yaml } from "@codemirror/lang-yaml";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { forEachDiagnostic, setDiagnosticsEffect } from "@codemirror/lint";
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import type { OutlineNode } from "@repo/element-index";
import { useEffect, useLayoutEffect, useRef } from "react";

import { editorWords, highlight, theme } from "#src/components/codemirror-look";
import { searchPanel } from "#src/components/codemirror-search";
import {
  fileServer,
  languageServer as languageServerOf,
  offsetOf,
  positionOf,
} from "#src/components/language-server";
import { openRename, type RenameRequest, renameFields } from "#src/components/rename-field";
import { setOutline, type StepOutline, stepMarks } from "#src/components/step-marks";
import { changeBetween } from "#src/lib/change-between";
import type { Position } from "#src/lib/completion-items";
import { type FileLanguage, lineEndings } from "#src/lib/files";
import type { LanguageServerClient } from "#src/lib/language-server";
import { dockerfileLanguage, envLanguage, sqlLanguage } from "#src/lib/stream-languages";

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
    case "yaml":
      return yaml();
    // GitHub's Markdown, with its tables, as the preview reads it.
    case "markdown":
      return markdown({ base: markdownLanguage });
    case "env":
      return envLanguage;
    case "dockerfile":
      return dockerfileLanguage;
    case "sql":
      return sqlLanguage;
    // A CSV is read as a table beside its source (V3-fichier-ordinaire); its source is text.
    case "csv":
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
  /**
   * Puts the caret on a line, at a character of it (its start by default), in the middle of the
   * view.
   */
  goTo: (line: number, character?: number) => void;
  /** Puts the caret on the first error TypeScript found, in the middle of the view. */
  goToError: () => void;
  /** Measures the editor again: it was hidden, and draws only the lines it thought it showed. */
  measure: () => void;
  /** Where the caret is, as the language server counts. */
  caret: () => Position;
  /** The line of the caret, from 1. */
  caretLine: () => number;
  /**
   * Asks the language server about the file, its text sent first: undefined without a server, or
   * without its answer.
   */
  ask: <T>(method: string, params: object) => Promise<T | undefined>;
  /** Opens the field of a rename over a range of the text, as the server counts. */
  rename: (
    request: Omit<RenameRequest, "from" | "to"> & { start: Position; end: Position },
  ) => void;
  /**
   * Writes a text of as many lines, each line that differs changed alone, so that the caret stays
   * where it is: one step of the history.
   */
  rewrite: (next: string) => void;
  /** The text selected, empty when none is. */
  selected: () => string;
  /** Takes the selection out of the text, as a cut does. */
  deleteSelection: () => void;
  /** Writes a text in place of the selection, as a paste does. */
  insert: (text: string) => void;
}

/** What the keys of the code ask of the pane (F-raccourcis): the pane knows the files and drafts. */
export type CodeCommand = "definition" | "references" | "rename" | "format";

/** The keys of the code commands, as CodeMirror names them. */
const COMMAND_KEYS: Record<CodeCommand, string> = {
  definition: "F12",
  references: "Shift-F12",
  rename: "F2",
  format: "Shift-Alt-f",
};

export interface Cursor {
  line: number;
  column: number;
}

/** Where the errors of a file start, in the order of its text: its hints and warnings left out. */
function errorsIn(state: EditorState) {
  const starts: number[] = [];
  forEachDiagnostic(state, (diagnostic, from) => {
    if (diagnostic.severity === "error") starts.push(from);
  });
  return starts.toSorted((a, b) => a - b);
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
  onErrors,
  onReady,
  onCommand,
  onOpenPart,
}: {
  text: string;
  language: FileLanguage;
  readOnly: boolean;
  /** The id of what names the file: a screen reader names the editor by it. */
  labelledBy: string;
  /** Completion, errors and hover from the project's TypeScript; none for other files. */
  languageServer?: FileLanguageServer | undefined;
  /** The outline of the workflow the file declares: its steps are marked in the gutter. */
  outline?: StepOutline | undefined;
  onChange: (text: string) => void;
  onCursor: (cursor: Cursor) => void;
  /** How many errors TypeScript finds in the file, each time it says them again (J35). */
  onErrors?: ((errors: number) => void) | undefined;
  onReady: (handle: FileEditorHandle) => void;
  /** A command asked by its key, or by Ctrl and a click on a name (its definition). */
  onCommand?: ((command: CodeCommand) => void) | undefined;
  /** Opens the drawer of a part of the workflow, from its card in the code. */
  onOpenPart?: ((node: OutlineNode) => void) | undefined;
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
    onErrors,
    onReady,
    onCommand,
    onOpenPart,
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
      onErrors,
      onReady,
      onCommand,
      onOpenPart,
    };
  });

  const stateFor = (doc: string) => {
    const options = latest.current;
    return EditorState.create({
      doc,
      extensions: [
        lock.current.of(lockOf(options.readOnly)),
        editorWords(),
        // Left of the numbers, as the marks of an IDE: the icon of each part of a workflow.
        stepMarks((node) => latest.current.onOpenPart?.(node)),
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
        searchPanel(),
        renameFields(),
        // The commands of the pane first: F2 and F12 are no keys of CodeMirror's own.
        keymap.of(
          Object.entries(COMMAND_KEYS).map(([command, key]) => ({
            key,
            preventDefault: true,
            run: () => {
              const run = latest.current.onCommand;
              run?.(command as CodeCommand);
              return run !== undefined;
            },
          })),
        ),
        // Tab leaves the editor, as it leaves any field: no keyboard trap.
        keymap.of([...searchKeymap, ...historyKeymap, ...foldKeymap, ...defaultKeymap]),
        // Ctrl and a click go to a definition, as in an IDE; Alt and a click add a caret.
        EditorView.clickAddsSelectionRange.of((event) => event.altKey),
        EditorView.domEventHandlers({
          click: (event, view) => {
            const run = latest.current.onCommand;
            if (!run || event.button !== 0 || !(event.ctrlKey || event.metaKey)) return false;
            const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (at === null) return false;
            view.dispatch({ selection: { anchor: at } });
            run("definition");
            return true;
          },
          // A right click asks about what it is on: the caret goes there, unless it is in the
          // selection, which a cut or a copy is about. A menu opened from the keyboard has no
          // place of its own: the caret stays.
          contextmenu: (event, view) => {
            const content = view.contentDOM.getBoundingClientRect();
            const inside =
              event.clientX >= content.left &&
              event.clientX <= content.right &&
              event.clientY >= content.top &&
              event.clientY <= content.bottom;
            if (!inside) return false;
            const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
            const { main } = view.state.selection;
            if (at !== null && (main.empty || at < main.from || at > main.to)) {
              view.dispatch({ selection: { anchor: at } });
            }
            return false;
          },
        }),
        theme,
        filling,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            // The editor ends its lines with \n whatever the file: a file written with \r\n gets
            // them back, or its first edit would save every line of it as changed.
            const doc = update.state.doc.toString();
            const crlf = lineEndings(latest.current.text) === "CRLF";
            latest.current.onChange(crlf ? doc.replaceAll("\n", "\r\n") : doc);
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            latest.current.onCursor({ line: line.number, column: head - line.from + 1 });
          }
          const linted = update.transactions.some((transaction) =>
            transaction.effects.some((effect) => effect.is(setDiagnosticsEffect)),
          );
          if (linted) latest.current.onErrors?.(errorsIn(update.state).length);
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
        editor.dispatch({
          changes: changeBetween(current, next),
          // A step of its own in the history: Ctrl Z takes back the edit, not the typing before.
          annotations: isolateHistory.of("full"),
          userEvent: "input.visual",
        });
      },
      measure: () => editor.requestMeasure(),
      goTo: (line, character = 0) => {
        const { doc } = editor.state;
        const target = doc.line(Math.min(Math.max(1, line), doc.lines));
        const at = Math.min(target.from + Math.max(0, character), target.to);
        editor.dispatch({
          selection: { anchor: at },
          effects: EditorView.scrollIntoView(at, { y: "center" }),
        });
        editor.focus();
      },
      goToError: () => {
        const [first] = errorsIn(editor.state);
        if (first === undefined) return;
        editor.dispatch({
          selection: { anchor: first },
          effects: EditorView.scrollIntoView(first, { y: "center" }),
        });
        editor.focus();
      },
      caret: () => positionOf(editor.state.doc, editor.state.selection.main.head),
      caretLine: () => editor.state.doc.lineAt(editor.state.selection.main.head).number,
      ask: async <T,>(method: string, params: object) => {
        const server = editor.state.facet(fileServer);
        return server ? server.ask<T>(editor, method, params) : undefined;
      },
      rename: ({ start, end, ...request }) => {
        const { doc } = editor.state;
        editor.dispatch({
          effects: openRename.of({
            ...request,
            from: offsetOf(doc, start),
            to: offsetOf(doc, end),
          }),
        });
      },
      rewrite: (next) => {
        const { doc } = editor.state;
        const lines = next.split("\n");
        editor.dispatch({
          changes: lines.flatMap((text, index) => {
            const line = doc.line(index + 1);
            if (line.text === text) return [];
            const { from, to, insert } = changeBetween(line.text, text);
            return [{ from: line.from + from, to: line.from + to, insert }];
          }),
          annotations: isolateHistory.of("full"),
          userEvent: "input.rename",
        });
      },
      selected: () => {
        const { main } = editor.state.selection;
        return editor.state.sliceDoc(main.from, main.to);
      },
      deleteSelection: () => {
        editor.dispatch(editor.state.replaceSelection(""), { userEvent: "delete.cut" });
        editor.focus();
      },
      insert: (inserted) => {
        editor.dispatch(editor.state.replaceSelection(inserted), { userEvent: "input.paste" });
        editor.focus();
      },
    });
    latest.current.onCursor({ line: 1, column: 1 });
    return () => editor.destroy();
  }, []);

  // Its text set from outside (put back as read, merged): the editor takes what differs, the caret
  // and the folds out of it kept, and its history starts afresh. The steps before it were made in
  // a text the draft no longer holds: Ctrl Z would bring that text back (the merge taken back), or
  // write it once more over the new one. Compared as the editor holds it, its lines ended by \n: a
  // file written with \r\n is the text it shows, not one to save again.
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const current = editor.state.doc.toString();
    const next = editor.state.toText(text).toString();
    if (current === next) return;
    editor.dispatch({
      changes: changeBetween(current, next),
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
