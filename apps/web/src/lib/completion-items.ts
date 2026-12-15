// The completions of the language server (ADR 0019), as the protocol gives them: shared by the
// Code view and whatever else asks TypeScript for them. No CodeMirror here, so that a part of the
// console that only asks does not pull the editor in.

import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";

/** A position of the language server: a line, and a character in UTF-16. */
export type Position = { line: number; character: number };

export type Range = { start: Position; end: Position };

export type TextEdit = { range: Range; newText: string };

/** A completion item, with the fields the console reads. */
export interface CompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  sortText?: string;
  filterText?: string;
  insertText?: string;
  /** 1 for plain text, 2 for a snippet. */
  insertTextFormat?: number;
  /** Over one range, or (an insert-replace edit) over the range of either. */
  textEdit?: TextEdit | { insert: Range; replace: Range; newText: string };
  additionalTextEdits?: TextEdit[];
  data?: unknown;
}

/**
 * The kind of a completion, as the protocol numbers it, by its name in CodeMirror (the class of
 * its icon, `cm-completionIcon-<kind>`). TypeScript gives a member of an object as a field (5), a
 * module path as a file (17) or a folder (19).
 */
const KINDS: Record<number, CompletionKind> = {
  1: "text",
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
  17: "file",
  19: "folder",
  20: "enum",
  21: "constant",
  22: "class",
  25: "type",
};

/**
 * What each kind of completion shows, wherever a list of them is drawn (the editor, the field of
 * an expression): a letter in a chip of the colour its code has, functions, names or types.
 */
export const COMPLETION_ICONS = {
  function: { letter: "ƒ", color: "var(--code-number)" },
  method: { letter: "m", color: "var(--code-number)" },
  property: { letter: "p", color: "var(--code-key)" },
  variable: { letter: "v", color: "var(--code-key)" },
  constant: { letter: "c", color: "var(--code-key)" },
  class: { letter: "C", color: "var(--code-literal)" },
  interface: { letter: "I", color: "var(--code-literal)" },
  type: { letter: "T", color: "var(--code-literal)" },
  enum: { letter: "E", color: "var(--code-literal)" },
  namespace: { letter: "N", color: "var(--code-literal)" },
  keyword: { letter: "k", color: "var(--muted-foreground)" },
  text: { letter: "t", color: "var(--muted-foreground)" },
  file: { letter: "F", color: "var(--code-string)" },
  folder: { letter: "D", color: "var(--code-string)" },
} as const;

export type CompletionKind = keyof typeof COMPLETION_ICONS;

/** Each kind in words. */
export const COMPLETION_NAMES = wordsOf(Object.keys(COMPLETION_ICONS) as CompletionKind[], (kind) =>
  i18n.t(`editor:completions.${kind}`),
);

/** The kind of an item by the number the protocol gives it; none for a kind it has no icon for. */
export function completionKindOf(kind: number | undefined): CompletionKind | undefined {
  return kind === undefined ? undefined : KINDS[kind];
}

/** The answer to `textDocument/completion`: a list, a list with whether it is complete, or none. */
export type CompletionAnswer =
  | CompletionItem[]
  | { isIncomplete?: boolean; items: CompletionItem[] }
  | null;

export function completionItemsOf(answer: CompletionAnswer): CompletionItem[] {
  return Array.isArray(answer) ? answer : (answer?.items ?? []);
}

/**
 * A copy of the items in the order of TypeScript, which knows what fits here: by `sortText`, or by
 * the label of an item without one.
 */
export function inServerOrder(items: CompletionItem[]): CompletionItem[] {
  return items.toSorted((a, b) => (a.sortText ?? a.label).localeCompare(b.sortText ?? b.label));
}
