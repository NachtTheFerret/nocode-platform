// The completions of the language server (ADR 0019), as the protocol gives them: shared by the
// Code view and whatever else asks TypeScript for them. No CodeMirror here, so that a part of the
// console that only asks does not pull the editor in.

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
