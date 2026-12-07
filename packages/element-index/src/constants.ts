import type { SyntaxNode } from "@lezer/common";

import { resolveImport } from "./places";
import { Source, children, importedBy, initializerOf } from "./syntax";

/** A constant a file declares at its top, with a value the schemas can show beside its name. */
export interface Constant {
  name: string;
  /** Its value as written: `70`, `"review"`, `true`. */
  value: string;
  /** The comment just above its declaration, its words alone. */
  comment?: string;
  /** Whether other files can import it. */
  exported: boolean;
  /** Where its name is: its line from 1, its column from 0. */
  line: number;
  character: number;
}

/** A name a file imports, and the file it comes from when that file is in the project. */
export interface ImportedName {
  local: string;
  imported: string;
  /** The file, without its extension, as the conventions of the project resolve it. */
  file?: string;
}

/**
 * The simple constants a file declares at its top (P12 A): a number, a string or a boolean, `as
 * const` or not. A list, an object or a computation (`24 * 3600`) is not one: its value says no
 * more beside its name than the code does.
 */
export function constantsOf(text: string): Constant[] {
  const source = new Source(text);
  const found: Constant[] = [];
  for (const node of children(source.top)) {
    const exported = node.name === "ExportDeclaration";
    const declaration = exported
      ? node.getChild("VariableDeclaration")
      : node.name === "VariableDeclaration"
        ? node
        : null;
    if (!declaration || source.of(declaration.firstChild!) !== "const") continue;
    // One name only: `const A = 1, B = 2` gives its first value to no name in particular.
    const names = declaration.getChildren("VariableDefinition");
    const name = names.length === 1 ? names[0] : undefined;
    const value = simple(source, initializerOf(declaration));
    if (!name || value === undefined) continue;
    const comment = commentBefore(source, node);
    const line = source.line(name.from);
    found.push({
      name: source.of(name),
      value,
      ...(comment ? { comment } : {}),
      exported,
      line,
      character: name.from - (source.text.lastIndexOf("\n", name.from - 1) + 1),
    });
  }
  return found;
}

/** What a file imports name by name, `import { A as B }` as B from A. */
export function importedNames(path: string, text: string): ImportedName[] {
  const source = new Source(text);
  return source.top.getChildren("ImportDeclaration").flatMap((declaration) => {
    const from = source.string(declaration.getChild("String"));
    if (from === undefined || !declaration.getChild("ImportGroup")) return [];
    const file = resolveImport(path, from);
    return importedBy(declaration)
      .filter((name) => name.parent?.name === "ImportGroup")
      .map((name) => {
        const before = name.prevSibling;
        const imported =
          before?.name === "as" && before.prevSibling
            ? source.of(before.prevSibling)
            : source.of(name);
        return { local: source.of(name), imported, ...(file ? { file } : {}) };
      });
  });
}

/** A number, a string or a boolean as written, `as const` taken off; nothing else. */
function simple(source: Source, node: SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.name === "AsExpression" || node.name === "BinaryExpression") {
    const [value, type] = children(node).filter((child) => child.name !== "as");
    return type && source.of(type) === "const" && node.getChild("as")
      ? simple(source, value)
      : undefined;
  }
  switch (node.name) {
    case "Number":
    case "String":
    case "BooleanLiteral":
      return source.of(node);
    case "TemplateString":
      // A template with nothing put in is a string.
      return node.getChild("Interpolation") ? undefined : source.of(node);
    case "UnaryExpression": {
      const [sign, number] = children(node);
      return sign && /^[-+]$/.test(source.of(sign)) && number?.name === "Number"
        ? source.of(node)
        : undefined;
    }
    default:
      return undefined;
  }
}

/** The words of the comment just above a declaration: a `/** … *\/` or `//` lines. */
function commentBefore(source: Source, node: SyntaxNode) {
  const lines: string[] = [];
  for (
    let before = node.prevSibling;
    before && (before.name === "LineComment" || before.name === "BlockComment");
    before = before.prevSibling
  ) {
    // Only what touches the declaration, line after line.
    const next = before.nextSibling!;
    if (source.line(next.from) - source.line(before.to) > 1) break;
    const text = source.of(before);
    lines.unshift(
      before.name === "LineComment"
        ? text.replace(/^\/\/\s?/, "")
        : text
            .replace(/^\/\*\*?|\*\/$/g, "")
            .split("\n")
            .map((line) => line.replace(/^\s*\*\s?/, "").trim())
            .join(" "),
    );
    if (before.name === "BlockComment") break;
  }
  const words = lines.join(" ").replace(/\s+/g, " ").trim();
  return words === "" ? undefined : words;
}
