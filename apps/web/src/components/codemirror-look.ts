import { HighlightStyle } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

// The look of CodeMirror in the console, shared by the values of a run and the editor of the
// files: its colours are the code tokens of the theme, so that it follows the dark and the light
// themes; its words are French.

export const highlight = HighlightStyle.define([
  { tag: tags.propertyName, color: "var(--code-key)" },
  { tag: tags.string, color: "var(--code-string)" },
  { tag: tags.number, color: "var(--code-number)" },
  { tag: [tags.bool, tags.null, tags.keyword], color: "var(--code-literal)" },
  // What only code has: its comments, its types, its definitions.
  { tag: [tags.comment, tags.meta], color: "var(--muted-foreground)", fontStyle: "italic" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--code-key)" },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: "var(--code-number)",
  },
  { tag: [tags.regexp, tags.special(tags.string)], color: "var(--code-string)" },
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
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "2px 8px" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-foreground)",
  },
  ".cm-completionDetail": { color: "var(--muted-foreground)", marginLeft: "0.75rem" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "600" },
  ".cm-diagnostic": { padding: "4px 8px" },
  ".cm-diagnostic-error": { borderLeft: "3px solid var(--destructive)" },
  ".cm-diagnostic-warning": { borderLeft: "3px solid var(--status-waiting)" },
  ".cm-diagnosticSource": { color: "var(--muted-foreground)" },
  // What a name is, on hover (`hoverDom` of the language server): its code wraps.
  ".cm-lsp-hover": { maxWidth: "36rem", padding: "0.25rem 0.5rem" },
  ".cm-lsp-hover pre": { margin: "0.25rem 0", whiteSpace: "pre-wrap" },
  ".cm-lsp-hover p": { margin: "0.25rem 0" },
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
export const FRENCH = EditorState.phrases.of({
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
