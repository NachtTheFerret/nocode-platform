import { type Tag, tagHighlighter, tags } from "@lezer/highlight";

// The colours of code, wherever it is drawn: in an editor (codemirror-look.ts), and outside one,
// in a hover of the language server or the diff of « Changements » (highlight-code.ts). One list
// of what each token is, so that a name has the same colour everywhere.

/** How each kind of token is drawn: the code tokens of the theme, dark or light. */
export const TOKEN_STYLES = {
  key: { color: "var(--code-key)" },
  string: { color: "var(--code-string)" },
  number: { color: "var(--code-number)" },
  literal: { color: "var(--code-literal)" },
  punctuation: { color: "var(--code-punctuation)" },
  comment: { color: "var(--muted-foreground)", fontStyle: "italic" },
  // What only Markdown has: its headings, its emphasis, its links.
  heading: { color: "var(--code-key)", fontWeight: "600" },
  strong: { fontWeight: "600" },
  emphasis: { fontStyle: "italic" },
  link: { color: "var(--code-string)", textDecoration: "underline" },
} as const;

export type TokenStyle = keyof typeof TOKEN_STYLES;

/** What each token of the syntax tree is drawn as. */
export const CODE_TOKENS: { tag: Tag | Tag[]; style: TokenStyle }[] = [
  { tag: tags.propertyName, style: "key" },
  { tag: tags.string, style: "string" },
  { tag: tags.number, style: "number" },
  { tag: [tags.bool, tags.null, tags.keyword], style: "literal" },
  // What only code has: its comments, its types, its definitions.
  { tag: [tags.comment, tags.meta], style: "comment" },
  { tag: [tags.typeName, tags.className, tags.namespace], style: "key" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], style: "number" },
  { tag: [tags.regexp, tags.special(tags.string)], style: "string" },
  { tag: [tags.punctuation, tags.brace, tags.squareBracket, tags.separator], style: "punctuation" },
  // Markdown: its marks (`#`, `*`, `>`, the bullets) as punctuation, its code as a number.
  { tag: tags.heading, style: "heading" },
  { tag: tags.strong, style: "strong" },
  { tag: tags.emphasis, style: "emphasis" },
  { tag: [tags.link, tags.url], style: "link" },
  { tag: tags.monospace, style: "number" },
  { tag: tags.quote, style: "comment" },
  { tag: tags.labelName, style: "key" },
  {
    tag: [tags.processingInstruction, tags.list, tags.contentSeparator],
    style: "punctuation",
  },
];

/** For code drawn outside an editor: each token's class is the name of its style. */
export const tokenHighlighter = tagHighlighter(
  CODE_TOKENS.flatMap(({ tag, style }) =>
    (Array.isArray(tag) ? tag : [tag]).map((one) => ({ tag: one, class: style })),
  ),
);

/** The style of a token from the classes the highlighter gave it: the last one wins, as in CSS. */
export function styleOf(classes: string) {
  const style = classes.split(" ").findLast((name) => name in TOKEN_STYLES);
  return style === undefined ? undefined : TOKEN_STYLES[style as TokenStyle];
}
