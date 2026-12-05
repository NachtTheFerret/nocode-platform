import type { SyntaxNode } from "@lezer/common";
import { parser } from "@lezer/javascript";

import type { Location } from "./types";

const typescript = parser.configure({ dialect: "ts" });

/** A file read once: its text, its tree, and the start of each line. */
export class Source {
  readonly top: SyntaxNode;
  private readonly lineStarts: number[];

  constructor(readonly text: string) {
    this.top = typescript.parse(text).topNode;
    this.lineStarts = [0];
    for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
      this.lineStarts.push(index + 1);
    }
  }

  of(node: SyntaxNode) {
    return this.text.slice(node.from, node.to);
  }

  /** The line of an offset, from 1. */
  line(offset: number) {
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((this.lineStarts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  }

  /** Where a node is; from `start` when what it is begins before it (a decorator). */
  at(node: SyntaxNode, start?: SyntaxNode): Location {
    const from = Math.min(node.from, start?.from ?? node.from);
    return { from, to: node.to, line: this.line(from), endLine: this.line(node.to) };
  }

  /**
   * The value of a literal: a string, a template with no `${}`, a number, a boolean. A string's
   * escapes are read as {@link cooked} reads them, and kept as written when it does not.
   */
  literal(node: SyntaxNode | null | undefined): string | number | boolean | undefined {
    if (!node) return undefined;
    const text = this.of(node);
    switch (node.name) {
      case "String":
        return plainString(text) ?? text.slice(1, -1);
      case "TemplateString":
        return node.getChild("Interpolation") ? undefined : text.slice(1, -1);
      case "Number": {
        // A BigInt (`10n`) or a number too large (`1e400`) is no number the editor can hold.
        const value = Number(text.replaceAll("_", ""));
        return Number.isFinite(value) ? value : undefined;
      }
      case "BooleanLiteral":
        return text === "true";
      default:
        return undefined;
    }
  }

  string(node: SyntaxNode | null | undefined) {
    const value = this.literal(node);
    return typeof value === "string" ? value : undefined;
  }

  /**
   * The text a string or a template with no `${}` holds, its escapes read as JavaScript reads
   * them: a string's those of JSON (`\n`, `\u0041`, its own quote), a template's `\n`, `\t`,
   * `\r`, `\\`, `` \` ``, `\$` and the quotes, and a line end typed in it (CRLF, CR) as `\n`.
   * Undefined for anything else, and for another escape (`\x41`, `\0`, `\u{…}`, a line
   * continued): its text would not say what the code holds.
   */
  cooked(node: SyntaxNode | null | undefined): string | undefined {
    if (node?.name === "String") return plainString(this.of(node));
    if (node?.name !== "TemplateString" || node.getChild("Interpolation")) return undefined;
    let known = true;
    const text = this.of(node)
      .slice(1, -1)
      // As JavaScript reads a template: an escaped `\r` is no line end, and stays.
      .replace(/\r\n?/g, "\n")
      .replace(/\\([\s\S])/g, (_, character: string) => {
        const read = TEMPLATE_ESCAPES[character];
        if (read === undefined) known = false;
        return read ?? character;
      });
    return known ? text : undefined;
  }

  /** A string, or a template whose `${…}` stay as written: `survey.${index}`. */
  pattern(node: SyntaxNode | null | undefined) {
    if (!node) return undefined;
    if (node.name === "TemplateString") return this.of(node).slice(1, -1);
    return this.string(node);
  }

  /**
   * A property of an object literal: its key (a name or a string), and what follows it: its
   * value after `:`, the parameters of a method, nothing for a shorthand `{ key }`.
   */
  entry(property: SyntaxNode) {
    // `async run() {}` starts with its modifier: the name is the first name or literal.
    const name = children(property).find((child) =>
      ["PropertyDefinition", "String", "Number"].includes(child.name),
    );
    if (!name) return undefined;
    const key = name.name === "PropertyDefinition" ? this.of(name) : this.string(name);
    if (key === undefined) return undefined;
    // A comment between the key, its colon and its value is none of them.
    const after = nextCode(name);
    const colon = after?.name === ":";
    const value = colon ? nextCode(after) : after;
    return { key, value: value ?? null, colon };
  }

  /** The properties of an object literal by name, the spreads and the shorthands left out. */
  properties(object: SyntaxNode | null | undefined) {
    const found = new Map<string, SyntaxNode>();
    if (object?.name !== "ObjectExpression") return found;
    for (const property of object.getChildren("Property")) {
      const entry = this.entry(property);
      if (entry?.value) found.set(entry.key, entry.value);
    }
    return found;
  }

  /**
   * The options of an object literal by name, as {@link properties}, but a shorthand `{ url }`
   * given by its name (a `PropertyDefinition`), which reads the variable of that name.
   */
  options(object: SyntaxNode | null | undefined) {
    const found = this.properties(object);
    if (object?.name !== "ObjectExpression") return found;
    for (const property of object.getChildren("Property")) {
      const entry = this.entry(property);
      const name = property.getChild("PropertyDefinition");
      if (entry && !entry.colon && !entry.value && name) found.set(entry.key, name);
    }
    return found;
  }

  /** The strings of an array literal: `["order.created"]`. */
  strings(node: SyntaxNode | null | undefined) {
    if (node?.name !== "ArrayExpression") return [];
    return children(node)
      .map((item) => this.string(item))
      .filter((item) => item !== undefined);
  }

  /** `a.b.c` as `["a", "b", "c"]`, or undefined for anything else. */
  path(node: SyntaxNode | null | undefined): string[] | undefined {
    if (!node) return undefined;
    if (node.name === "VariableName") return [this.of(node)];
    if (node.name !== "MemberExpression") return undefined;
    const object = node.firstChild;
    const property = node.lastChild;
    const head = this.path(object);
    if (!head || property?.name !== "PropertyName") return undefined;
    return [...head, this.of(property)];
  }
}

let last: Source | undefined;

/**
 * A whole file read, the last one kept: the reader, the names of a value and the writer read the
 * same text in turn, and the reader the text an edit gave. A Source and its tree never change once
 * built, so they can share it. A snippet (a condition, code typed in a field) is read with `new
 * Source`, and never takes the file's place.
 */
export function sourceOf(text: string) {
  if (last?.text !== text) last = new Source(text);
  return last;
}

/** The escapes of a template the reader reads, as what they stand for. */
const TEMPLATE_ESCAPES: Record<string, string> = {
  "\\": "\\",
  "`": "`",
  $: "$",
  n: "\n",
  t: "\t",
  r: "\r",
  '"': '"',
  "'": "'",
};

/** Whether each escape of a quoted string is one JSON reads, its own quote for `\"` or `\'`. */
function plainEscapes(text: string) {
  const quote = text[0];
  for (let index = text.indexOf("\\"); index !== -1; index = text.indexOf("\\", index + 2)) {
    const next = text.slice(index + 1, index + 6);
    if (next[0] !== quote && !/^(?:[\\/bfnrt]|u[0-9a-fA-F]{4})/.test(next)) return false;
  }
  return true;
}

/**
 * What a quoted string holds when its escapes are all {@link plainEscapes}: JSON reads it then
 * as JavaScript does, once the characters JavaScript takes as they are and JSON does not (a tab)
 * are escaped. Undefined otherwise.
 */
function plainString(text: string) {
  if (!plainEscapes(text)) return undefined;
  let escaped = "";
  for (const character of text) {
    const code = character.charCodeAt(0);
    escaped += code < 0x20 ? `\\u${code.toString(16).padStart(4, "0")}` : character;
  }
  try {
    return unquoteStrictly(escaped);
  } catch {
    return undefined;
  }
}

/** `"a"` or `'a'` read by JSON: it throws when JSON does not read it. */
function unquoteStrictly(text: string) {
  if (text.startsWith('"')) return JSON.parse(text) as string;
  const inner = text.slice(1, -1).replaceAll(/\\'/g, "'").replaceAll(/"/g, '\\"');
  return JSON.parse(`"${inner}"`) as string;
}

/** The sibling after a node, its comments passed over. */
export function nextCode(node: SyntaxNode) {
  let next = node.nextSibling;
  while (next?.name.endsWith("Comment")) next = next.nextSibling;
  return next;
}

/** The children of a node, its punctuation and its comments left out. */
export function children(node: SyntaxNode) {
  const found: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (!/^[[\](){},;.:]$|^⚠$|Comment$/.test(child.name)) found.push(child);
  }
  return found;
}

/** What binds names in a declaration or a parameter: a name, or a pattern of them. */
export const BINDS = new Set(["VariableDefinition", "ObjectPattern", "ArrayPattern"]);

/**
 * The names a binding or a pattern binds: `[x, { y, z: [w] }]` binds x, y and w. What follows an
 * `=` in it is a default value: names there are not bound.
 */
export function bindings(node: SyntaxNode): SyntaxNode[] {
  if (node.name === "VariableDefinition") return [node];
  const found: SyntaxNode[] = [];
  let value = false;
  for (const child of children(node)) {
    if (child.name === "Equals") {
      value = true;
      continue;
    }
    if (value) {
      value = false;
      continue;
    }
    if (BINDS.has(child.name) || child.name === "PatternProperty") found.push(...bindings(child));
  }
  return found;
}

/**
 * What a declaration, a parameter list, a loop's spec or a catch binds: each of a `const` (`const
 * a = …, { b, c: d } = …`), a function's or a class's name, not what a value or a default holds
 * (the parameters of a function in it, a method's, a callback's in a loop's list).
 */
export const boundBy = (node: SyntaxNode | null | undefined) =>
  node
    ? children(node)
        .filter((child) => BINDS.has(child.name))
        .flatMap(bindings)
    : [];

/** The names an import binds: those of its braces, its default one, its namespace. */
export function importedBy(declaration: SyntaxNode) {
  const group = declaration.getChild("ImportGroup");
  return [
    ...(group ? group.getChildren("VariableDefinition") : []),
    ...declaration.getChildren("VariableDefinition"),
  ];
}

/**
 * The `type` a name of import braces is imported with (`type A`, `type A as B`), if any: the
 * braces are flat, each name read back to the `,` or the `{` before it.
 */
export function inlineType(name: SyntaxNode) {
  for (
    let node = name.prevSibling;
    node && node.name !== "," && node.name !== "{";
    node = node.prevSibling
  ) {
    if (node.name === "type") return node;
  }
  return undefined;
}

/** What declares a type at the top of a file, with its name in a `TypeDefinition`. */
export const TYPE_DECLARATIONS = new Set(["TypeAliasDeclaration", "InterfaceDeclaration"]);

/**
 * What declares a value at the top of a file, with its name in a `VariableDefinition`; an enum's
 * is in a `TypeDefinition`, as a type's.
 */
export const VALUE_DECLARATIONS = new Set([
  "FunctionDeclaration",
  "ClassDeclaration",
  "VariableDeclaration",
  "EnumDeclaration",
]);

/**
 * The declarations at the top of a file, exported or not, with what each binds (`bound`, in the
 * order of the text) and their names: the one reading of the file's top, which the scope of a
 * value, the names the writer gives and the event's schema share.
 */
export function topDeclarations(source: Source) {
  const declares = (node: SyntaxNode) =>
    VALUE_DECLARATIONS.has(node.name) || TYPE_DECLARATIONS.has(node.name);
  return children(source.top).flatMap((node) => {
    const declared = node.name === "ExportDeclaration" ? children(node).find(declares) : node;
    if (!declared || !declares(declared)) return [];
    const bound = topBound(declared);
    return [{ declared, bound, names: bound.map((name) => source.of(name)) }];
  });
}

/**
 * What a declaration at the top of a file binds: a type's or an enum's name, else what
 * {@link boundBy} gives.
 */
function topBound(declaration: SyntaxNode) {
  return TYPE_DECLARATIONS.has(declaration.name) || declaration.name === "EnumDeclaration"
    ? declaration.getChildren("TypeDefinition")
    : boundBy(declaration);
}

/** Whether a node lies in one of `ranges`. */
export const within = (node: SyntaxNode, ranges: readonly { from: number; to: number }[]) =>
  ranges.some((range) => node.from >= range.from && node.to <= range.to);

/** Whether a node reads a name: `x`, or the shorthand property `{ x }`. */
export function readsName(node: SyntaxNode) {
  if (node.name === "VariableName") return true;
  const property = node.parent;
  return (
    node.name === "PropertyDefinition" &&
    property?.name === "Property" &&
    property.parent?.name === "ObjectExpression" &&
    children(property).length === 1
  );
}

/** How many nodes of a file the parser could not read: an edit must not add any. */
export function parseErrors(source: Source) {
  let count = 0;
  source.top.cursor().iterate((node) => {
    if (node.type.isError) count += 1;
  });
  return count;
}

/** The arguments of a call. */
export function argumentsOf(call: SyntaxNode) {
  const list = call.getChild("ArgList");
  return list ? children(list) : [];
}

/** Every node under `node` (itself included) that `match` accepts, in the order of the text. */
export function findAll(node: SyntaxNode, match: (candidate: SyntaxNode) => boolean) {
  const found: SyntaxNode[] = [];
  const cursor = node.cursor();
  do {
    if (match(cursor.node)) found.push(cursor.node);
  } while (cursor.next() && cursor.from < node.to);
  return found.filter((candidate) => candidate.from >= node.from && candidate.to <= node.to);
}

/** The parts of an `if`: its test in parentheses, its branch, and its `else` (a block or an `if`). */
export function ifBranches(node: SyntaxNode) {
  const test = node.getChild("ParenthesizedExpression");
  // Nodes are made again at each access: they are compared by place, not by identity.
  const [thenBranch, elseBranch] = children(node).filter(
    (child) => child.from !== test?.from && child.name !== "if" && child.name !== "else",
  );
  return { test, thenBranch, elseBranch };
}

/** The value a `return` gives, if it gives one. */
export function returnedValue(node: SyntaxNode) {
  const value = node.firstChild?.nextSibling;
  return value && value.name !== ";" ? value : undefined;
}

/** The value a variable declaration gives: `const x = <value>`. */
export function initializerOf(declaration: SyntaxNode) {
  const equals = declaration.getChild("Equals");
  return equals?.nextSibling ?? null;
}

/** An `await` taken off: `await x` is read as `x`. */
export function awaited(node: SyntaxNode | null | undefined) {
  return node?.name === "AwaitExpression" ? node.lastChild : node;
}
