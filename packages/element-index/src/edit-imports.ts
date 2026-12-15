import type { SyntaxNode } from "@lezer/common";

import type { NewPart } from "./edit";
import { declaredNames } from "./edit-names";
import { quoted, refuse, type Writer } from "./edit-writer";
import { findAll, importedBy, inlineType, readsName, within } from "./syntax";
import { ENGINE_MODULE } from "./workflow";

// The imports of a workflow file, as an edit changes them: a new part imports what it uses, and a
// removal takes out the names nothing reads any more. Each import is written as the formatter
// writes it, in its place among the others.

/** The longest line the formatter keeps on one line. */
export const LINE_WIDTH = 100;
/** Where `httpRequest` comes from. */
const RUNTIME_MODULE = "@repo/workflow/runtime";
/** Where the operators of a `where` come from (database.ts says it too; it imports this file). */
const DRIZZLE_MODULE = "drizzle-orm";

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
        ...("table" in part ? [[part.table.local, part.table.from] as [string, string]] : []),
        // The condition a delete starts with, which holds no row.
        ...(part.does === "delete" ? [["inArray", DRIZZLE_MODULE] as [string, string]] : []),
        // What a count or a total asks of its rows.
        ...(part.does === "count" || part.does === "sum"
          ? [[part.does, DRIZZLE_MODULE] as [string, string]]
          : []),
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
    // A value: Nest reads the class of a constructor parameter when the code runs.
    case "call":
      return [[part.function.local, part.function.from]];
    default:
      return [];
  }
}

/**
 * The names in the braces of `import { a, type B, c as d } from "…"`, as written, read from the
 * tree; undefined for another form, and for braces that hold a comment, which stay as written.
 */
function specifiersOf(writer: Writer, declaration: SyntaxNode) {
  return declaration.getChild("type") ? undefined : bracedNames(writer, declaration);
}

/** As {@link specifiersOf}, of an `import type { … }` too; where each starts. */
function bracedNames(writer: Writer, declaration: SyntaxNode) {
  const group = declaration.getChild("ImportGroup");
  if (!group) return undefined;
  const specifiers: { text: string; local: string; from: number }[] = [];
  let start: number | undefined;
  for (let child = group.firstChild; child; child = child.nextSibling) {
    if (child.name.endsWith("Comment") || child.type.isError) return undefined;
    if (child.name === "{" || child.name === "}" || child.name === ",") {
      start = undefined;
      continue;
    }
    start ??= child.from;
    if (child.name === "VariableDefinition") {
      specifiers.push({
        text: writer.text.slice(start, child.to),
        local: writer.source.of(child),
        from: start,
      });
      start = undefined;
    }
  }
  return specifiers;
}

/** The module an import declaration names. */
const moduleOf = (writer: Writer, declaration: SyntaxNode) =>
  writer.source.string(declaration.getChild("String"));

/** The names of an import with `name` among them: before the first it sorts before, case aside. */
function withName(specifiers: { text: string }[], name: string) {
  const index = specifiers.findIndex(
    (specifier) => sortKey(name).localeCompare(sortKey(specifier.text)) < 0,
  );
  const at = index === -1 ? specifiers.length : index;
  return [...specifiers.slice(0, at), { text: name }, ...specifiers.slice(at)];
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
function importsAlready(writer: Writer, name: string, module: string) {
  const { source } = writer;
  for (const declaration of source.top.getChildren("ImportDeclaration")) {
    const local = importedBy(declaration).find((node) => source.of(node) === name);
    if (!local) continue;
    if (declaration.getChild("type")) refuse(`Ce fichier importe déjà ${name} comme type.`);
    const from = moduleOf(writer, declaration) ?? "";
    if (from !== module && !(fromProject(from) && fromProject(module))) {
      refuse(`Ce fichier a déjà un nom ${name}, importé d'ailleurs.`);
    }
    const type = inlineType(local);
    if (type) writer.change(type.from, type.nextSibling?.from ?? type.to, "");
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
  const declarations = writer.source.top.getChildren("ImportDeclaration");
  const existing = declarations.find(
    (declaration) =>
      moduleOf(writer, declaration) === module && specifiersOf(writer, declaration) !== undefined,
  );
  if (existing) {
    writeImport(writer, existing, withName(specifiersOf(writer, existing) ?? [], name));
    return;
  }
  addImportLine(writer, [name], module);
}

/**
 * {@link ensureImport} for a name the code reads when it runs: an `import type` that has it
 * becomes an import of values, its other names each marked `type`.
 */
export function ensureValue(writer: Writer, name: string, module: string) {
  const { source } = writer;
  const typed = source.top
    .getChildren("ImportDeclaration")
    .find(
      (declaration) =>
        declaration.getChild("type") &&
        moduleOf(writer, declaration) === module &&
        importedBy(declaration).some((node) => source.of(node) === name),
    );
  const keyword = typed?.getChild("type");
  if (!typed || !keyword) return ensureImport(writer, name, module);
  writer.change(keyword.from, keyword.nextSibling?.from ?? keyword.to, "");
  for (const specifier of bracedNames(writer, typed) ?? []) {
    if (specifier.local !== name) writer.change(specifier.from, specifier.from, "type ");
  }
}

/**
 * The names of `module` the code in `replaced` now reads, imported, and those nothing reads any
 * more once the code there is replaced taken out, each import written once: the operators of a
 * `where` that changes. Adding one and taking another out of the same braces in two changes
 * would overlap.
 */
export function syncImports(
  writer: Writer,
  replaced: readonly { from: number; to: number }[],
  needed: readonly string[],
  module: string,
) {
  const missing = needed.filter((name) => !importsAlready(writer, name, module));
  const { used, inRanges } = namesRead(writer, replaced);
  let added = missing.length === 0;
  for (const declaration of writer.source.top.getChildren("ImportDeclaration")) {
    const specifiers = specifiersOf(writer, declaration);
    if (!specifiers) continue;
    const ofModule = moduleOf(writer, declaration) === module;
    let kept: { text: string }[] = specifiers.filter(
      (specifier) =>
        !inRanges.has(specifier.local) ||
        used.has(specifier.local) ||
        (ofModule && needed.includes(specifier.local)),
    );
    if (ofModule && !added) {
      for (const name of missing) kept = withName(kept, name);
      added = true;
    }
    if (kept.length !== specifiers.length || kept.some((one, at) => one !== specifiers[at])) {
      writeImport(writer, declaration, kept);
    }
  }
  if (!added)
    addImportLine(
      writer,
      missing.toSorted((a, b) => sortKey(a).localeCompare(sortKey(b))),
      module,
    );
}

/** A new import of `names` from `module`, among the imports of its kind, in the order of modules. */
function addImportLine(writer: Writer, names: readonly string[], module: string) {
  const declarations = writer.source.top.getChildren("ImportDeclaration");
  const line = `import { ${names.join(", ")} } from ${quoted(module)};`;
  // Among the imports of its kind (packages, then the project's), in the order of their modules.
  const sameKind = declarations.filter((declaration) => {
    const from = moduleOf(writer, declaration);
    return from !== undefined && fromProject(from) === fromProject(module);
  });
  const next = sameKind.find(
    (declaration) => (moduleOf(writer, declaration) ?? "").localeCompare(module) > 0,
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
 * `name` imported from `module` in place of `old`, which the code in `replaced` read (an edit
 * that changes which element it names). When nothing else reads `old`, the new name takes its
 * place in one change: in the braces of `old` when they import from `module`, or as its whole
 * line when it was alone there and no other import of `module` has braces. Otherwise `name` is
 * added, and `old` goes when nothing reads it any more. Taken out and put in at the same line,
 * the two would overlap.
 */
export function swapImport(
  writer: Writer,
  old: string,
  name: string,
  module: string,
  replaced: readonly { from: number; to: number }[],
) {
  if (importsAlready(writer, name, module)) {
    dropUnusedImports(writer, replaced);
    return;
  }
  if (!namesRead(writer, replaced).used.has(old) && importInPlace(writer, old, name, module)) {
    return;
  }
  ensureImport(writer, name, module);
  dropUnusedImports(writer, replaced);
}

/** The import of `old` made that of `name` from `module`, in one change: says whether it was. */
function importInPlace(writer: Writer, old: string, name: string, module: string) {
  const declarations = writer.source.top.getChildren("ImportDeclaration");
  for (const declaration of declarations) {
    const specifiers = specifiersOf(writer, declaration);
    if (!specifiers?.some((specifier) => specifier.local === old)) continue;
    const others = specifiers.filter((specifier) => specifier.local !== old);
    if (moduleOf(writer, declaration) === module) {
      writeImport(writer, declaration, withName(others, name));
      return true;
    }
    const braces = declarations.some(
      (other) =>
        other.from !== declaration.from &&
        moduleOf(writer, other) === module &&
        specifiersOf(writer, other) !== undefined,
    );
    if (others.length > 0 || declaration.getChild("VariableDefinition") || braces) return false;
    writer.change(declaration.from, declaration.to, `import { ${name} } from ${quoted(module)};`);
    return true;
  }
  return false;
}

/**
 * The names the code reads out of `ranges`, the imports themselves aside (`used`), and those the
 * code in `ranges` reads (`inRanges`).
 */
function namesRead(writer: Writer, ranges: readonly { from: number; to: number }[]) {
  const { source } = writer;
  const declarations = source.top.getChildren("ImportDeclaration");
  const used = new Set<string>();
  const inRanges = new Set<string>();
  for (const node of findAll(source.top, (node) => readsName(node) || node.name === "TypeName")) {
    if (within(node, ranges)) inRanges.add(source.of(node));
    else if (!within(node, declarations)) used.add(source.of(node));
  }
  return { used, inRanges };
}

/** The names of `names` this file imports, taken out of its imports: an import left empty goes. */
export function dropImports(writer: Writer, names: ReadonlySet<string>) {
  for (const declaration of writer.source.top.getChildren("ImportDeclaration")) {
    const specifiers = specifiersOf(writer, declaration);
    if (!specifiers) continue;
    const kept = specifiers.filter((specifier) => !names.has(specifier.local));
    if (kept.length !== specifiers.length) writeImport(writer, declaration, kept);
  }
}

/** The names this file imports that nothing reads once `ranges` are gone: they go too. */
export function dropUnusedImports(writer: Writer, ranges: readonly { from: number; to: number }[]) {
  const { source } = writer;
  const declarations = source.top.getChildren("ImportDeclaration");
  // What the code left reads, out of the imports themselves; what the code that goes read.
  const { used, inRanges: removedNames } = namesRead(writer, ranges);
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
