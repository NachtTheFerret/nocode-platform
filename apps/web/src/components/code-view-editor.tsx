import { defaultKeymap } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import {
  foldAll,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  syntaxHighlighting,
  syntaxTree,
  unfoldAll,
} from "@codemirror/language";
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useLayoutEffect, useRef } from "react";

// CodeMirror 6, read only: loaded with the page of a run, never with the lists. Its colours are
// the code tokens of the theme, so that it follows the dark and the light themes; its words are
// French.

const highlight = HighlightStyle.define([
  { tag: tags.propertyName, color: "var(--code-key)" },
  { tag: tags.string, color: "var(--code-string)" },
  { tag: tags.number, color: "var(--code-number)" },
  { tag: [tags.bool, tags.null, tags.keyword], color: "var(--code-literal)" },
  {
    tag: [tags.punctuation, tags.brace, tags.squareBracket, tags.separator],
    color: "var(--code-punctuation)",
  },
]);

/**
 * The editor in the colours of the console, dark or light alike: every surface CodeMirror would
 * draw in its light defaults (its field and buttons of search, its caret, its focus outline, its
 * gutter border) reads a token of the theme instead. It scrolls itself, both ways, up to
 * `--code-max-h` (set by the block): a scroll bar sideways stays in sight under a tall value.
 */
const theme = EditorView.theme({
  "&": {
    backgroundColor: "transparent",
    color: "var(--foreground)",
    fontSize: "var(--code-size)",
    maxHeight: "var(--code-max-h, 32rem)",
  },
  // The block shows the focus, as a field does: no dotted outline inside it.
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "var(--code-leading)",
    overflow: "auto",
  },
  ".cm-content": { caretColor: "var(--foreground)" },
  ".cm-gutters, .cm-gutters.cm-gutters-before": {
    backgroundColor: "transparent",
    color: "var(--muted-foreground)",
    border: "none",
  },
  // A marker as wide as the text sets it, whatever the glyph: the text shown while the editor
  // loads is placed at the same offset.
  ".cm-foldGutter span": { display: "inline-block", minWidth: "1rem", textAlign: "center" },
  // The line of the caret once the value has the focus, not line 1 of every value at rest.
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" },
  "&.cm-focused .cm-activeLine, &.cm-focused .cm-activeLineGutter": {
    backgroundColor: "color-mix(in oklch, var(--foreground) 5%, transparent)",
  },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--muted)",
    border: "none",
    color: "var(--muted-foreground)",
    padding: "0 4px",
  },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in oklch, var(--primary) 22%, transparent)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "color-mix(in oklch, var(--primary) 30%, transparent)",
  },
  ".cm-panels": { backgroundColor: "var(--popover)", color: "var(--popover-foreground)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panel.cm-search": { padding: "4px 32px 6px 8px" },
  ".cm-panel.cm-search label": {
    fontSize: "0.75rem",
    color: "var(--muted-foreground)",
    display: "inline-flex",
    alignItems: "center",
  },
  ".cm-panel.cm-search input[type=checkbox]": { accentColor: "var(--primary)" },
  ".cm-panel.cm-search [name=close]": {
    top: "4px",
    right: "6px",
    color: "var(--muted-foreground)",
    fontSize: "1rem",
    lineHeight: "1",
    padding: "2px 4px",
    borderRadius: "var(--radius-sm)",
    cursor: "pointer",
  },
  ".cm-panel.cm-search [name=close]:hover": { color: "var(--foreground)" },
  ".cm-textfield": {
    fontSize: "0.75rem",
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    border: "1px solid var(--input)",
    borderRadius: "var(--radius-sm)",
    padding: "2px 6px",
    outline: "none",
  },
  ".cm-textfield:focus": {
    borderColor: "var(--ring)",
    boxShadow: "0 0 0 3px color-mix(in oklch, var(--ring) 50%, transparent)",
  },
  ".cm-button, .cm-button:active": {
    fontSize: "0.75rem",
    backgroundImage: "none",
    backgroundColor: "var(--secondary)",
    color: "var(--secondary-foreground)",
    border: "1px solid var(--input)",
    borderRadius: "var(--radius-sm)",
    padding: "2px 8px",
    cursor: "pointer",
  },
  ".cm-button:hover": {
    backgroundColor: "color-mix(in oklch, var(--secondary), var(--foreground) 8%)",
  },
  ".cm-button:focus-visible, .cm-panel.cm-search [name=close]:focus-visible": {
    outline: "2px solid var(--ring)",
    outlineOffset: "1px",
  },
  ".cm-searchMatch": {
    backgroundColor: "color-mix(in oklch, var(--status-waiting) 35%, transparent)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "color-mix(in oklch, var(--status-waiting) 65%, transparent)",
  },
  // A finger needs a wider fold marker than a mouse, and a whole label to tick a box: the box
  // itself keeps its size (styles.css makes the fields of the search panel 44 px tall).
  "@media (pointer: coarse)": {
    ".cm-foldGutter .cm-gutterElement": { minWidth: "1.5rem" },
    ".cm-panel.cm-search label": { minHeight: "2.75rem" },
    ".cm-panel.cm-search input[type=checkbox]": {
      minHeight: "auto",
      width: "1.125rem",
      height: "1.125rem",
    },
  },
});

/** The words of CodeMirror: its search panel, its folding, what it announces. */
const FRENCH = EditorState.phrases.of({
  Find: "Chercher",
  Replace: "Remplacer",
  next: "suivant",
  previous: "précédent",
  all: "tout",
  "match case": "respecter la casse",
  "by word": "mot entier",
  regexp: "expression régulière",
  replace: "remplacer",
  "replace all": "tout remplacer",
  close: "fermer",
  "current match": "occurrence en cours",
  "replaced match on line $": "occurrence remplacée ligne $",
  "replaced $ matches": "$ occurrences remplacées",
  "on line": "ligne",
  "Go to line": "Aller à la ligne",
  go: "aller",
  // « Lignes repliées 3 à 12. »
  "Folded lines": "Lignes repliées",
  "Unfolded lines": "Lignes dépliées",
  to: "à",
  "folded code": "code replié",
  unfold: "déplier",
  "Fold line": "Replier la ligne",
  "Unfold line": "Déplier la ligne",
});

/** A node of the syntax tree, typed without importing @lezer/common, which is not ours to import. */
type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;

/** The JSON path at a position: `$.input.items[2].sku`, from the syntax tree. */
function pathAt(state: EditorState, position: number) {
  const parts: string[] = [];
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(position, -1);
  while (node) {
    const parent: SyntaxNode | null = node.parent;
    if (node.name === "Property") {
      const name = node.getChild("PropertyName");
      if (name) {
        const key = JSON.parse(state.sliceDoc(name.from, name.to)) as string;
        parts.unshift(/^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`);
      }
    } else if (parent?.name === "Array" && !["[", "]", ","].includes(node.name)) {
      let index = 0;
      for (let sibling = node.prevSibling; sibling; sibling = sibling.prevSibling) {
        if (!["[", "]", ","].includes(sibling.name)) {
          index += 1;
        }
      }
      parts.unshift(`[${index}]`);
    }
    node = parent;
  }
  return `$${parts.join("")}`;
}

export interface EditorHandle {
  search: () => void;
  foldAll: () => void;
  unfoldAll: () => void;
}

/**
 * The one change that turns `before` into `after`: what lies between their common start and their
 * common end. A value read again mostly differs in a few characters (the clock of a run), and
 * what the change does not touch keeps its folds and its selection.
 */
function changeBetween(before: string, after: string) {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before.charCodeAt(start) === after.charCodeAt(start)) {
    start += 1;
  }
  let end = 0;
  while (
    end < shortest - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  ) {
    end += 1;
  }
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

export default function CodeViewEditor({
  text,
  labelledBy,
  wrap,
  onPath,
  onReady,
}: {
  text: string;
  /** The id of the title of the value: a screen reader names the editor by it. */
  labelledBy: string;
  wrap: boolean;
  onPath: (path: string) => void;
  onReady: (handle: EditorHandle) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const wrapping = useRef(new Compartment());
  const latest = useRef({ text, labelledBy, wrap, onPath, onReady });
  useEffect(() => {
    latest.current = { text, labelledBy, wrap, onPath, onReady };
  });

  // One editor for the life of the block: a value read again replaces its text, never the editor,
  // which keeps its scroll and its search. Made before the browser paints: its text, which stood in
  // for it while its code loaded, is gone by then, and a frame of an empty block would pull up all
  // that is under it.
  useLayoutEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: latest.current.text,
        extensions: [
          EditorState.readOnly.of(true),
          FRENCH,
          lineNumbers(),
          foldGutter({
            markerDOM: (open) => {
              const marker = document.createElement("span");
              marker.textContent = open ? "▾" : "▸";
              return marker;
            },
          }),
          highlightActiveLine(),
          highlightSelectionMatches(),
          json(),
          syntaxHighlighting(highlight),
          search({ top: true }),
          keymap.of([...searchKeymap, ...foldKeymap, ...defaultKeymap]),
          theme,
          wrapping.current.of(latest.current.wrap ? EditorView.lineWrapping : []),
          EditorView.updateListener.of((update) => {
            if (update.selectionSet) {
              latest.current.onPath(pathAt(update.state, update.state.selection.main.head));
            }
          }),
          // Named by its title: every value of a page told apart. aria-readonly says the rest.
          // Read only, it stays editable for the caret (the path under it) and the selection:
          // `inputmode` keeps a touch screen from opening its keyboard on a tap.
          EditorView.contentAttributes.of({
            "aria-labelledby": latest.current.labelledBy,
            "aria-readonly": "true",
            inputmode: "none",
          }),
        ],
      }),
    });
    view.current = editor;
    latest.current.onReady({
      search: () => openSearchPanel(editor),
      foldAll: () => foldAll(editor),
      unfoldAll: () => unfoldAll(editor),
    });
    return () => editor.destroy();
  }, []);

  useEffect(() => {
    const editor = view.current;
    const before = editor?.state.doc.toString();
    if (editor && before !== undefined && before !== text) {
      editor.dispatch({ changes: changeBetween(before, text) });
    }
  }, [text]);

  useEffect(() => {
    view.current?.dispatch({
      effects: wrapping.current.reconfigure(wrap ? EditorView.lineWrapping : []),
    });
  }, [wrap]);

  return <div ref={host} />;
}
