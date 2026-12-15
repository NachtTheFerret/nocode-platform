import { HighlightStyle } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import { i18n } from "#src/i18n/i18n";
import { CODE_TOKENS, TOKEN_STYLES } from "#src/lib/code-tokens";
import { COMPLETION_ICONS } from "#src/lib/completion-items";

// The look of CodeMirror in the console, shared by the values of a run and the editor of the
// files: its colours are the code tokens of the theme, so that it follows the dark and the light
// themes; its words are French.

export const highlight = HighlightStyle.define(
  CODE_TOKENS.map(({ tag, style }) => ({ tag, ...TOKEN_STYLES[style] })),
);

/**
 * The editor in the colours of the console, dark or light alike: every surface CodeMirror would
 * draw in its light defaults (its field and buttons of search, its caret, its focus outline, its
 * gutter border) reads a token of the theme instead. It scrolls itself, both ways, up to
 * `--code-max-h` (set by the block): a scroll bar sideways stays in sight under a tall value.
 */
export const theme = EditorView.theme({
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
  // The caret drawn by CodeMirror (`drawSelection`): black in its base theme, which takes the editor
  // for a light one whatever the console's theme. One class more than its rule.
  "&.cm-editor .cm-cursor, &.cm-editor .cm-dropCursor": {
    borderLeftColor: "var(--foreground)",
    borderLeftWidth: "2px",
  },
  // The surface of the block under the line numbers, not transparent: the code scrolled sideways
  // passes under them, and showed through. A block on a card sets `--code-surface`.
  ".cm-gutters, .cm-gutters.cm-gutters-before": {
    backgroundColor: "var(--code-surface, var(--background))",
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
  // A folded block, as a muted chip: « {… 12 clés} » in a value, « … » in code.
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--muted)",
    border: "none",
    borderRadius: "var(--radius-sm)",
    color: "var(--muted-foreground)",
    fontFamily: "var(--font-sans)",
    fontSize: "0.9em",
    margin: "0 2px",
    padding: "0 4px",
    cursor: "pointer",
  },
  ".cm-foldPlaceholder:hover": { color: "var(--foreground)" },
  // The selection in the blue of a chosen row, under the colours of the code: the base theme's
  // light lilac (#d7d4f0 once focused) made light code unreadable on a dark page. Its rules are
  // longer than a rule of a theme: the same paths, from the editor, win over them.
  ".cm-selectionMatch": {
    backgroundColor: "color-mix(in oklch, var(--selected-border) 16%, transparent)",
  },
  "&.cm-editor .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection": {
    background: "color-mix(in oklch, var(--selected-border) 20%, transparent)",
  },
  "&.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused .cm-content ::selection":
    { background: "color-mix(in oklch, var(--selected-border) 34%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--popover)", color: "var(--popover-foreground)" },
  // The tooltips of the language server (completion, errors, hover), in the colours of a menu.
  ".cm-tooltip": {
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    boxShadow: "0 4px 16px color-mix(in oklch, black 25%, transparent)",
    fontFamily: "var(--font-mono)",
    fontSize: "var(--code-size)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": {
    fontFamily: "var(--font-mono)",
    maxHeight: "16rem",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {
    display: "flex",
    alignItems: "center",
    padding: "2px 8px 2px 4px",
  },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-foreground)",
  },
  // What each item is, as a letter in a chip of the colour its code has: functions, names, types.
  ".cm-completionIcon": {
    flex: "none",
    width: "1.35em",
    height: "1.35em",
    lineHeight: "1.35em",
    padding: "0",
    marginRight: "0.5em",
    borderRadius: "4px",
    fontFamily: "var(--font-sans)",
    fontSize: "0.75em",
    fontWeight: "700",
    textAlign: "center",
    opacity: "1",
    color: "var(--muted-foreground)",
    backgroundColor: "color-mix(in oklch, currentColor 16%, transparent)",
  },
  ...Object.fromEntries(
    Object.entries(COMPLETION_ICONS).map(([kind, { letter, color }]) => [
      `.cm-completionIcon.cm-completionIcon-${kind}`,
      { color, "&:after": { content: JSON.stringify(letter) } },
    ]),
  ),
  ".cm-completionDetail": {
    color: "var(--muted-foreground)",
    fontStyle: "normal",
    marginLeft: "auto",
    paddingLeft: "1.5rem",
  },
  // What was typed, in the blue of a chosen row, in each item: the list says why it is there.
  ".cm-completionMatchedText": {
    textDecoration: "none",
    fontWeight: "700",
    color: "var(--selected-border)",
  },
  ".cm-diagnostic": { padding: "4px 8px" },
  ".cm-diagnostic-error": { borderLeft: "3px solid var(--destructive)" },
  ".cm-diagnostic-warning": { borderLeft: "3px solid var(--status-waiting)" },
  ".cm-diagnostic-info, .cm-diagnostic-hint": { borderLeft: "3px solid var(--muted-foreground)" },
  ".cm-diagnosticSource": { color: "var(--muted-foreground)" },
  ".cm-diagnosticOriginal": {
    marginTop: "4px",
    color: "var(--muted-foreground)",
    fontSize: "0.85em",
    whiteSpace: "pre-wrap",
  },
  ".cm-lintRange-active": {
    backgroundColor: "color-mix(in oklch, var(--status-waiting) 25%, transparent)",
  },
  // What is never read, greyed, and what is deprecated, struck through, with no wavy line: what
  // TypeScript tags so (language-server.ts), as an editor of code shows it.
  "& .cm-lintRange.cm-unnecessary": { backgroundImage: "none", opacity: "0.5" },
  "& .cm-lintRange.cm-deprecated": {
    backgroundImage: "none",
    textDecoration: "line-through",
    textDecorationColor: "var(--muted-foreground)",
  },
  // What a name is, on hover (`hoverDom` of the language server): its code coloured, and wrapped.
  ".cm-lsp-hover": {
    maxWidth: "36rem",
    padding: "0.375rem 0.625rem",
    fontFamily: "var(--font-sans)",
    fontSize: "0.8125rem",
    lineHeight: "1.5",
  },
  ".cm-lsp-hover pre": {
    margin: "0",
    whiteSpace: "pre-wrap",
    fontFamily: "var(--font-mono)",
    fontSize: "var(--code-size)",
  },
  ".cm-lsp-hover pre + *": {
    borderTop: "1px solid var(--border)",
    marginTop: "0.375rem",
    paddingTop: "0.375rem",
  },
  ".cm-lsp-hover p": { margin: "0.25rem 0" },
  ".cm-lsp-hover code": {
    fontFamily: "var(--font-mono)",
    fontSize: "0.9em",
    backgroundColor: "var(--muted)",
    borderRadius: "4px",
    padding: "0 3px",
  },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  // The fields and buttons of the panels CodeMirror still draws itself (« Aller à la ligne »,
  // Ctrl Alt G), in the colours of the console rather than its light defaults.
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
  ".cm-button:focus-visible": { outline: "2px solid var(--ring)", outlineOffset: "1px" },
  ".cm-searchMatch": {
    backgroundColor: "color-mix(in oklch, var(--status-waiting) 35%, transparent)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "color-mix(in oklch, var(--status-waiting) 65%, transparent)",
  },
  // A finger needs a wider fold marker than a mouse.
  "@media (pointer: coarse)": {
    ".cm-foldGutter .cm-gutterElement": { minWidth: "1.5rem" },
  },
});

/**
 * The words of CodeMirror: its folding, what it announces, its panels. The search panel is ours
 * (codemirror-search.tsx). Read as an editor is made, in the language shown then.
 */
export const editorWords = () =>
  EditorState.phrases.of({
    close: i18n.t("values:editor.close"),
    "current match": i18n.t("values:editor.currentMatch"),
    "replaced match on line $": i18n.t("values:editor.replacedOnLine"),
    "replaced $ matches": i18n.t("values:editor.replacedMany"),
    "on line": i18n.t("values:editor.onLine"),
    "Go to line": i18n.t("values:editor.goToLine"),
    go: i18n.t("values:editor.go"),
    // « Lignes repliées 3 à 12. »
    "Folded lines": i18n.t("values:editor.foldedLines"),
    "Unfolded lines": i18n.t("values:editor.unfoldedLines"),
    to: i18n.t("values:editor.to"),
    "folded code": i18n.t("values:editor.foldedCode"),
    unfold: i18n.t("values:editor.unfold"),
    "Fold line": i18n.t("values:editor.foldLine"),
    "Unfold line": i18n.t("values:editor.unfoldLine"),
  });
