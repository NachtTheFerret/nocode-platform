import { defaultKeymap } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import {
  codeFolding,
  foldAll,
  foldGutter,
  foldKeymap,
  syntaxHighlighting,
  syntaxTree,
  unfoldAll,
} from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { useEffect, useLayoutEffect, useRef } from "react";

import { editorWords, highlight, theme } from "#src/components/codemirror-look";
import { searchPanel } from "#src/components/codemirror-search";
import { i18n } from "#src/i18n/i18n";
import { changeBetween } from "#src/lib/change-between";

// CodeMirror 6, read only: loaded with the page of a run, never with the lists.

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

/**
 * What a folded object or array holds, from the syntax tree: « 12 clés », « 3 éléments ». The
 * range folded is inside its braces, which stay in sight: `{… 12 clés}`.
 */
function foldedCount(state: EditorState, range: { from: number; to: number }) {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(range.from, -1);
  while (node && node.name !== "Object" && node.name !== "Array") node = node.parent;
  if (!node) return undefined;
  let count = 0;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (
      node.name === "Object" ? child.name === "Property" : !["[", "]", ","].includes(child.name)
    ) {
      count += 1;
    }
  }
  return i18n.t(node.name === "Object" ? "values:keys" : "values:items", { count });
}

export interface EditorHandle {
  search: () => void;
  foldAll: () => void;
  unfoldAll: () => void;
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
          editorWords(),
          lineNumbers(),
          codeFolding({
            preparePlaceholder: foldedCount,
            placeholderDOM: (_view, onclick, count: string | undefined) => {
              const chip = document.createElement("span");
              chip.className = "cm-foldPlaceholder";
              chip.textContent = count === undefined ? "…" : `… ${count}`;
              chip.title = i18n.t("values:unfold");
              chip.setAttribute(
                "aria-label",
                count === undefined
                  ? i18n.t("values:foldedCode")
                  : i18n.t("values:foldedCount", { held: count }),
              );
              chip.onclick = onclick;
              return chip;
            },
          }),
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
          searchPanel(),
          keymap.of([...searchKeymap, ...foldKeymap, ...defaultKeymap]),
          theme,
          wrapping.current.of(latest.current.wrap ? EditorView.lineWrapping : []),
          EditorView.updateListener.of((update) => {
            if (update.selectionSet) {
              latest.current.onPath(pathAt(update.state, update.state.selection.main.head));
            }
          }),
          // Named by its title: every value of a page told apart. CodeMirror marks it aria-readonly
          // from the read only facet. Read only, it stays editable for the caret (the path under it)
          // and the selection: `inputmode` keeps a touch screen from opening its keyboard on a tap.
          EditorView.contentAttributes.of({
            "aria-labelledby": latest.current.labelledBy,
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
