import type { Position, Range } from "#src/lib/completion-items";
import { ROOT } from "#src/lib/language-server";

// What the language server answers about places in the code (ADR 0019): definitions, references,
// and the edits of a rename, read into paths of the branch and plain changes of text.

/** A place in a file of the branch: its path, and where in it, as the protocol counts. */
export interface CodeLocation {
  path: string;
  range: Range;
}

type Location = { uri: string; range: Range };
type LocationLink = { targetUri: string; targetRange: Range; targetSelectionRange: Range };

/** A file the server names, as a path of the branch; undefined for one outside it. */
export function pathOfUri(uri: string): string | undefined {
  if (!uri.startsWith(ROOT)) return undefined;
  const path = decodeURIComponent(uri.slice(ROOT.length));
  return path === "" ? undefined : path;
}

/** Whether a path is a file of the repository: not what an install brings (`node_modules`). */
export const inRepository = (path: string) => !path.split("/").includes("node_modules");

/**
 * The places of an answer to `definition` or `references`: one, a list of them, or links (where a
 * definition is shown from its name). Those outside the branch come with their name only.
 */
export function locationsOf(answer: Location | Location[] | LocationLink[] | null | undefined): {
  inside: CodeLocation[];
  outside: string[];
} {
  const list: (Location | LocationLink)[] =
    answer === null || answer === undefined ? [] : Array.isArray(answer) ? answer : [answer];
  const inside: CodeLocation[] = [];
  const outside: string[] = [];
  for (const item of list) {
    const uri = "targetUri" in item ? item.targetUri : item.uri;
    const range = "targetUri" in item ? item.targetSelectionRange : item.range;
    const path = pathOfUri(uri);
    if (path !== undefined && inRepository(path)) inside.push({ path, range });
    else outside.push(path ?? uri);
  }
  return { inside, outside };
}

export interface TextEdit {
  range: Range;
  newText: string;
}

type WorkspaceEdit = {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: ({ textDocument: { uri: string }; edits: TextEdit[] } | { kind: string })[];
};

/**
 * The edits of a rename, by path of the branch. Undefined when the server would also create,
 * rename or delete a file, or change one outside the branch: the editor does not do it.
 */
export function editsByPath(edit: WorkspaceEdit | null | undefined) {
  if (!edit) return undefined;
  const byUri = new Map<string, TextEdit[]>();
  for (const [uri, edits] of Object.entries(edit.changes ?? {})) byUri.set(uri, edits);
  for (const change of edit.documentChanges ?? []) {
    if (!("textDocument" in change)) return undefined;
    byUri.set(change.textDocument.uri, [
      ...(byUri.get(change.textDocument.uri) ?? []),
      ...change.edits,
    ]);
  }
  const byPath = new Map<string, TextEdit[]>();
  for (const [uri, edits] of byUri) {
    const path = pathOfUri(uri);
    if (path === undefined || !inRepository(path)) return undefined;
    if (edits.length > 0) byPath.set(path, edits);
  }
  return byPath;
}

/** The offset of a position in a text whose lines end with \n, as the editor holds it. */
export function offsetIn(text: string, { line, character }: Position) {
  let offset = 0;
  for (let at = 0; at < line; at += 1) {
    const end = text.indexOf("\n", offset);
    if (end === -1) return text.length;
    offset = end + 1;
  }
  const end = text.indexOf("\n", offset);
  return Math.min(offset + character, end === -1 ? text.length : end);
}

/** The position of an offset in a text whose lines end with \n, as the language server counts. */
export function positionIn(text: string, offset: number): Position {
  const before = text.slice(0, offset);
  const line = before.split("\n").length - 1;
  return { line, character: offset - (before.lastIndexOf("\n") + 1) };
}

/** The text of a range of a text. */
export const textAt = (text: string, range: Range) =>
  text.slice(offsetIn(text, range.start), offsetIn(text, range.end));

/** A text with edits made in it, all of them about the text as it was. */
export function withEdits(text: string, edits: readonly TextEdit[]) {
  const changes = edits
    .map((edit) => ({
      from: offsetIn(text, edit.range.start),
      to: offsetIn(text, edit.range.end),
      insert: edit.newText,
    }))
    .toSorted((a, b) => b.from - a.from);
  let result = text;
  for (const change of changes) {
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  return result;
}

/** A name TypeScript can have: what a rename may write. */
export const isIdentifier = (name: string) => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name);
