import type { SyntaxNode } from "@lezer/common";
import { parser } from "@lezer/javascript";

import type { TextChange } from "./edit";

// The code that reads a name renamed, a column or the field of an event (gardening test of
// 2026-12-15, L3 and L12). TypeScript renames what it can link to the name: not what reads it
// through a type made from it (the row of a table, the payload of an event). It refuses those
// places once the name is gone: where the old name is in what it refuses is read here.

const script = parser.configure({ dialect: "ts" });
const scriptWithTags = parser.configure({ dialect: "ts jsx" });

const treeOf = (path: string, text: string) =>
  (/\.[jt]sx$/.test(path) ? scriptWithTags : script).parse(text);

/** A part of a text, its end excluded. */
export interface TextSpan {
  from: number;
  to: number;
}

/** What is at an offset: the name that starts there. */
function nodeAt(path: string, text: string, offset: number) {
  return treeOf(path, text).resolveInner(offset, 1);
}

/**
 * Whether code elsewhere may read the name at an offset: the key of an object (a column of a
 * table, a field of a schema), or what the file exports. A name of its own stays in its file.
 */
export function readElsewhere(path: string, text: string, offset: number) {
  const node = nodeAt(path, text, offset);
  if (node.name === "PropertyDefinition") return node.parent?.name === "Property";
  if (node.name !== "VariableDefinition" && node.name !== "TypeDefinition") return false;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === "ExportDeclaration") return parent.parent?.name === "Script";
    if (!parent.name.endsWith("Declaration")) return false;
  }
  return false;
}

/** Whether a name stands for a key and its value: `{ stock }`, written or taken apart. */
const isShort = (node: SyntaxNode) =>
  (node.name === "PropertyDefinition" &&
    node.parent?.name === "Property" &&
    node.nextSibling?.name !== ":") ||
  (node.name === "VariableDefinition" && node.parent?.name === "PatternProperty");

/**
 * The change that gives `next` to a place that reads `name`, when the place is that name and
 * nothing else: `row.stock`, `row["stock"]`, the key of an object. `{ stock }` keeps the variable:
 * `{ quantity: stock }`.
 */
export function readerChange(
  path: string,
  text: string,
  place: TextSpan,
  name: string,
  next: string,
): TextChange | undefined {
  const word = text.slice(place.from, place.to);
  if (word === `"${name}"` || word === `'${name}'`) {
    return { from: place.from + 1, to: place.to - 1, insert: next };
  }
  if (word !== name) return undefined;
  return isShort(nodeAt(path, text, place.from))
    ? { from: place.from, to: place.from, insert: `${next}: ` }
    : { from: place.from, to: place.to, insert: next };
}

/**
 * The keys `name` among what is given to the call around a place. TypeScript refuses a whole
 * call that has several forms (`.values({ … })` of Drizzle) at its first key, or at another one,
 * never at the one that is gone.
 */
export function keyChanges(
  path: string,
  text: string,
  place: TextSpan,
  name: string,
  next: string,
): TextChange[] {
  let given: SyntaxNode | null = nodeAt(path, text, place.from);
  // The name of the method refused, `.values`, is before what it is given.
  const call = given.name === "PropertyName" ? given.parent?.parent : undefined;
  given = call?.name === "CallExpression" ? call.getChild("ArgList") : given;
  while (given && (given.name !== "ArgList" || given.to < place.to)) given = given.parent;
  if (!given) return [];
  const changes: TextChange[] = [];
  given.cursor().iterate((node) => {
    if (node.name !== "PropertyDefinition" || text.slice(node.from, node.to) !== name) return;
    const change = readerChange(path, text, node, name, next);
    if (change && node.node.parent?.name === "Property") changes.push(change);
  });
  return changes;
}

/** The name written as the key of what starts at `value`, `stock: integer()`, and where. */
export function keyBefore(text: string, value: number) {
  const match = /(["']?)([\p{L}_$][\p{L}\p{N}_$]*)\1\s*:\s*$/u.exec(text.slice(0, value));
  return match ? { name: match[2]!, from: match.index + match[1]!.length } : undefined;
}
