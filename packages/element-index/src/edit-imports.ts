import type { SyntaxNode } from "@lezer/common";

import type { NewPart } from "./edit";
import { declaredNames, importedBy } from "./edit-names";
import { quoted, readsName, refuse, within, type Writer } from "./edit-writer";
import { findAll } from "./syntax";
import { ENGINE_MODULE } from "./workflow";

// The imports of a workflow file, as an edit changes them: a new part imports what it uses, and a
// removal takes out the names nothing reads any more. Each import is written as the formatter
// writes it, in its place among the others.

/** The longest line the formatter keeps on one line. */
const LINE_WIDTH = 100;
/** Where `httpRequest` comes from. */
const RUNTIME_MODULE = "@repo/workflow/runtime";

/** Code imported from a project file: `#src/…` or relative. */
const fromProject = (module: string) => module.startsWith("#") || module.startsWith(".");

/** The order the formatter sorts names in: case aside, `type` aside. */
const sortKey = (specifier: string) => specifier.replace(/^type\s+/, "").toLowerCase();

/** What a new part needs imported: each name, and the module it comes from. */
export function importsFor(part: NewPart): [string, string][] {
  switch (part.kind) {
    case "step":
      return [
        ...(part.does === "http" ? [["httpRequest", RUNTIME_MODULE] as [string, string]] : []),
        ["Step", ENGINE_MODULE],
      ];
    case "sleep":
      return [["sleep", ENGINE_MODULE]];
    case "wait":
      return [
        ["waitFor", ENGINE_MODULE],
        [part.event.local, part.event.from],
      ];
    case "emit":
      return [
        ["emit", ENGINE_MODULE],
        [part.event.local, part.event.from],
      ];
    case "fail":
      return [["WorkflowError", ENGINE_MODULE]];
    case "group":
      return [["group", ENGINE_MODULE]];
    default:
      return [];
  }
}

/**
 * The names in the braces of `import { a, type B, c as d } from "…"`, as written, read from the
 * tree; undefined for another form, and for braces that hold a comment, which stay as written.
 */
function specifiersOf(writer: Writer, declaration: SyntaxNode) {
  const group = declaration.getChild("ImportGroup");
  if (!group || declaration.getChild("type")) return undefined;
  const specifiers: { text: string; local: string }[] = [];
  let start: number | undefined;
  for (let child = group.firstChild; child; child = child.nextSibling) {
    if (child.name.endsWith("Comment") || child.type.isError) return undefined;
    if (child.name === "{" || child.name === "}" || child.name === ",") {
      start = undefined;
      continue;
    }
    start ??= child.from;
    if (child.name === "VariableDefinition") {
      specifiers.push({ text: writer.text.slice(start, child.to), local: writer.source.of(child) });
      start = undefined;
    }
  }
  return specifiers;
}

/**
 * Writes the names of an import again, in the order given. None left: its braces go when it
 * has a default name too, else the whole declaration.
 */
function writeImport(writer: Writer, declaration: SyntaxNode, specifiers: { text: string }[]) {
  const { text } = writer;
  const group = declaration.getChild("ImportGroup");
  if (!group) return;
  if (specifiers.length === 0) {
    if (declaration.getChild("VariableDefinition")) {
      // `import x, { a } from "m"` becomes `import x from "m"`.
      const comma = group.prevSibling;
      writer.change(comma?.name === "," ? comma.from : group.from, group.to, "");
      return;
    }
    const first = writer.lineAt(declaration.from);
    const last = writer.lineAt(declaration.to);
    const alone =
      text.slice(first.from, declaration.from).trim() === "" &&
      text.slice(declaration.to, last.to).trim() === "";
    if (alone) {
      writer.change(first.from, Math.min(last.to + 1, text.length), "");
    } else {
      const spaces = /^[ \t]*/.exec(text.slice(declaration.to))?.[0].length ?? 0;
      writer.change(declaration.from, declaration.to + spaces, "");
    }
    return;
  }
  const names = specifiers.map((specifier) => specifier.text);
  const before = text.slice(writer.lineAt(declaration.from).from, group.from);
  const after = text.slice(group.to, writer.lineAt(declaration.to).to);
  const single = `{ ${names.join(", ")} }`;
  const written =
    before.length + single.length + after.length <= LINE_WIDTH
      ? single
      : `{\n${names.map((name) => `${writer.unit}${name},`).join("\n")}\n}`;
  writer.change(group.from, group.to, written);
}

/**
 * Whether the file already binds `name` as what `module` exports: imported from it (or, for an
 * element of the project, from another path to it). An inline `type name` is made a value; a
 * name imported as a type only, from elsewhere, or declared here is refused.
 */
export function importsAlready(writer: Writer, name: string, module: string) {
  const { source } = writer;
  for (const declaration of source.top.getChildren("ImportDeclaration")) {
    const local = importedBy(declaration).find((node) => source.of(node) === name);
    if (!local) continue;
    if (declaration.getChild("type")) refuse(`Ce fichier importe déjà ${name} comme type.`);
    const from = source.string(declaration.getChild("String")) ?? "";
    if (from !== module && !(fromProject(from) && fromProject(module))) {
      refuse(`Ce fichier a déjà un nom ${name}, importé d'ailleurs.`);
    }
    for (
      let sibling = local.prevSibling;
      sibling && sibling.name !== "," && sibling.name !== "{";
      sibling = sibling.prevSibling
    ) {
      if (sibling.name === "type") {
        writer.change(sibling.from, sibling.nextSibling?.from ?? sibling.to, "");
      }
    }
    return true;
  }
  if (declaredNames(writer).has(name)) {
    refuse(`Ce fichier déclare déjà un nom ${name} : changez-le dans la vue Code.`);
  }
  return false;
}

/** Makes sure the file imports `name` from `module`: in its import of it, or a new one. */
export function ensureImport(writer: Writer, name: string, module: string) {
  if (importsAlready(writer, name, module)) return;
  const { source } = writer;
  const declarations = source.top.getChildren("ImportDeclaration");
  const moduleOf = (declaration: SyntaxNode) => source.string(declaration.getChild("String"));
  const existing = declarations.find(
    (declaration) =>
      moduleOf(declaration) === module && specifiersOf(writer, declaration) !== undefined,
  );
  if (existing) {
    const specifiers = specifiersOf(writer, existing) ?? [];
    // Before the first name it sorts before, case aside: the others keep their order.
    const index = specifiers.findIndex(
      (specifier) => sortKey(name).localeCompare(sortKey(specifier.text)) < 0,
    );
    const at = index === -1 ? specifiers.length : index;
    writeImport(writer, existing, [
      ...specifiers.slice(0, at),
      { text: name },
      ...specifiers.slice(at),
    ]);
    return;
  }
  const line = `import { ${name} } from ${quoted(module)};`;
  // Among the imports of its kind (packages, then the project's), in the order of their modules.
  const sameKind = declarations.filter((declaration) => {
    const from = moduleOf(declaration);
    return from !== undefined && fromProject(from) === fromProject(module);
  });
  const next = sameKind.find(
    (declaration) => (moduleOf(declaration) ?? "").localeCompare(module) > 0,
  );
  if (next) {
    const at = writer.lineAt(next.from).from;
    writer.change(at, at, `${line}\n`);
    return;
  }
  const last = sameKind.at(-1);
  if (last) {
    const at = writer.lineAt(last.to).to;
    writer.change(at, at, `\n${line}`);
    return;
  }
  // The first of its kind: the project's after the packages, with a blank line between.
  const anyLast = declarations.at(-1);
  if (anyLast && fromProject(module)) {
    const at = writer.lineAt(anyLast.to).to;
    writer.change(at, at, `\n\n${line}`);
  } else if (declarations[0]) {
    const at = writer.lineAt(declarations[0].from).from;
    writer.change(at, at, `${line}\n\n`);
  } else {
    writer.change(0, 0, `${line}\n\n`);
  }
}

/**
 * The import of `old`, when it imports only it (`import { old } from "…"`), becomes that of
 * `name` from `module`, in place: an import taken out and one put in at the same line would
 * overlap. Says whether it did.
 */
export function replaceImport(writer: Writer, old: string, name: string, module: string) {
  for (const declaration of writer.source.top.getChildren("ImportDeclaration")) {
    const specifiers = specifiersOf(writer, declaration);
    if (specifiers?.length !== 1 || specifiers[0]?.local !== old) continue;
    if (declaration.getChild("VariableDefinition")) return false;
    writer.change(declaration.from, declaration.to, `import { ${name} } from ${quoted(module)};`);
    return true;
  }
  return false;
}

/** The names this file imports that nothing reads once `ranges` are gone: they go too. */
export function dropUnusedImports(writer: Writer, ranges: { from: number; to: number }[]) {
  const { source } = writer;
  const declarations = source.top.getChildren("ImportDeclaration");
  // What the code left reads, out of the imports themselves; what the code that goes read.
  const used = new Set<string>();
  const removedNames = new Set<string>();
  for (const node of findAll(source.top, (node) => readsName(node) || node.name === "TypeName")) {
    if (within(node, ranges)) removedNames.add(source.of(node));
    else if (!within(node, declarations)) used.add(source.of(node));
  }
  for (const declaration of declarations) {
    const specifiers = specifiersOf(writer, declaration);
    if (!specifiers) continue;
    const kept = specifiers.filter(
      (specifier) => !removedNames.has(specifier.local) || used.has(specifier.local),
    );
    if (kept.length === specifiers.length) continue;
    writeImport(writer, declaration, kept);
  }
}
