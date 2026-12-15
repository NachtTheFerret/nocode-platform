import type { SyntaxNode } from "@lezer/common";

import { TABLES_FOLDER } from "./create-elements";
import { applyChanges } from "./edit";
import { dropImports } from "./edit-imports";
import { Writer } from "./edit-writer";
import { namesFile, readsImports } from "./move-imports";
import { resolveImport } from "./places";
import { classes, decoratorSettings } from "./read-file";
import { say } from "./say";
import {
  argumentsOf,
  children,
  findAll,
  importedBy,
  readsName,
  type Source,
  sourceOf,
  topDeclarations,
  within,
} from "./syntax";
import { calleeOf, pathOf } from "./workflow";

// A file deleted from the explorer (the owner's ask of 2026-12-09): what creating its element
// wrote in other files goes with it, as those creations wrote it (V3-nouvel-element): its export
// in the schema of the tables, its place in the lists of a NestJS module (`providers`,
// `controllers`, `imports`, `exports`, the events of `WorkflowsModule.forFeature`), the route of a
// controller that does nothing but run it; and the imports only those read. What else still
// names it is not changed, but said line by line: a workflow that reads a table, waits for an
// event, calls a function, a file that imports a helper. The person decides.

/** A file deleted, as the files that import it name it. */
export interface DeletedFile {
  path: string;
  /** The names it exports; none for a file that is no code. */
  names: string[];
  /**
   * The modules that export its names too, by the project's conventions: `@repo/db` for a table,
   * which the schema of the tables exports.
   */
  via: string[];
}

/** What a file is once another is deleted, as {@link afterDeletion} gives it. */
export interface FileAfterDeletion {
  /** Its text, with what the creation of the file deleted wrote there taken out. */
  text: string;
  /** What is taken out, in words: « NotifyCarrier from its providers ». */
  undone: string[];
  /** The lines that still name the file deleted, from 1, each with its text trimmed. */
  mentions: { line: number; text: string }[];
  /**
   * Whether this deletion leaves it with nothing of its own: a controller it took the last route
   * from, with nothing left in it but its constructor, as creating the workflow made it. It goes
   * too (first pass of the staging test of 2026-12-13), and what lists it with it.
   */
  emptied: boolean;
}

/** The package the code imports the tables from. */
const DATABASE_PACKAGE = "@repo/db";

/** The words of a list that goes with the last of its names, said already: none. */
const WITH_ITS_LAST = "";

/** The lists of a module that name classes or modules a creation adds. */
const MODULE_LISTS = new Set(["imports", "providers", "controllers", "exports"]);

/** The file at `path` as the files that import it name it. */
export function deletedFile(path: string, text: string | undefined): DeletedFile {
  const names = text === undefined || !readsImports(path) ? [] : exportedNames(sourceOf(text));
  const via = path.startsWith(`${TABLES_FOLDER}/`) ? [DATABASE_PACKAGE] : [];
  return { path, names, via };
}

/** The names a file exports, in the order of its text: `export { e as f }` exports f. */
function exportedNames(source: Source) {
  const declared = new Map(topDeclarations(source).map((top) => [top.declared.from, top.names]));
  const names: string[] = [];
  for (const node of children(source.top)) {
    // A re-export (`export * from "./a"`) exports what another file declares.
    if (node.name !== "ExportDeclaration" || node.getChild("String")) continue;
    const group = node.getChild("ExportGroup");
    if (group) {
      for (const name of group.getChildren("VariableName")) {
        if (name.nextSibling?.name !== "as") names.push(source.of(name));
      }
      continue;
    }
    for (const child of children(node)) names.push(...(declared.get(child.from) ?? []));
  }
  return names;
}

/** The module an import or an export names, and whether it names the file deleted, or how. */
function naming(path: string, source: Source, declaration: SyntaxNode, deleted: DeletedFile) {
  const module = source.string(declaration.getChild("String"));
  if (module === undefined) return undefined;
  const target = resolveImport(path, module);
  if (target !== undefined && namesFile(target, deleted.path)) return "file" as const;
  return deleted.via.includes(module) ? ("via" as const) : undefined;
}

/**
 * The names a file binds by its imports of the file deleted: all those of an import of the file,
 * those of its names by a module that exports them too. Each import with the names it binds so.
 */
function importsOfDeleted(path: string, source: Source, deleted: DeletedFile) {
  return source.top.getChildren("ImportDeclaration").flatMap((declaration) => {
    const how = naming(path, source, declaration, deleted);
    if (how === undefined) return [];
    const locals = importedBy(declaration).filter((local) => {
      if (how === "file") return true;
      // `{ a as b }`: what the module exports is the name before `as`.
      const imported = local.prevSibling?.name === "as" ? local.prevSibling.prevSibling : local;
      return imported !== null && deleted.names.includes(source.of(imported));
    });
    // An import by a module that exports them too, of none of them: it names something else.
    if (how === "via" && locals.length === 0) return [];
    return [{ declaration, locals: locals.map((local) => source.of(local)) }];
  });
}

/** Where the code reads names, out of the imports: a name read, or a type named. */
function reads(source: Source) {
  const imports = source.top.getChildren("ImportDeclaration");
  return findAll(
    source.top,
    (node) => (readsName(node) || node.name === "TypeName") && !within(node, imports),
  );
}

/**
 * The lines from `from` to `to`, with the line break that ends them, when nothing else is on them
 * but a comma or a semicolon after; undefined when something is.
 */
function ownLines(text: string, from: number, to: number) {
  const start = text.lastIndexOf("\n", from - 1) + 1;
  if (text.slice(start, from).trim() !== "") return undefined;
  const end = text.indexOf("\n", to);
  const lineEnd = end === -1 ? text.length : end;
  if (!/^\s*[,;]?\s*$/.test(text.slice(to, lineEnd))) return undefined;
  return { from: start, to: end === -1 ? text.length : end + 1 };
}

/**
 * Takes a node out of the list or the object it is in, among `siblings`: its lines when it has
 * them to itself, else it and the comma between it and the next one, or the one before.
 */
function removeAmong(writer: Writer, node: SyntaxNode, siblings: readonly SyntaxNode[]) {
  const lines = ownLines(writer.text, node.from, node.to);
  if (lines) {
    writer.change(lines.from, lines.to, "");
    return;
  }
  const at = siblings.findIndex((sibling) => sibling.from === node.from);
  const next = siblings[at + 1];
  const previous = siblings[at - 1];
  if (next) writer.change(node.from, next.from, "");
  else if (previous) writer.change(previous.to, node.to, "");
  else writer.change(node.from, node.to, "");
}

/** The items of a list written, its brackets and commas aside. */
const itemsOf = (list: SyntaxNode) => children(list);

/** The properties of an object written. */
const propertiesOf = (object: SyntaxNode) => object.getChildren("Property");

/** A key of a property, as written: `providers`. */
const keyOf = (source: Source, property: SyntaxNode) => source.entry(property)?.key;

/** The value of a property: what follows its `:`. */
const valueOf = (property: SyntaxNode) => property.lastChild;

/**
 * One thing a creation of the file deleted wrote here, taken out, with its words; undefined when
 * there is none left. `emptied` holds the lists this deletion emptied, by their module and key:
 * they go next, and so do the declarations of events it emptied.
 */
function undoOne(
  writer: Writer,
  path: string,
  deleted: DeletedFile,
  emptied: Set<string>,
): string | undefined {
  const { source } = writer;
  // Its export, as the schema of the tables has it: the whole declaration.
  for (const node of source.top.getChildren("ExportDeclaration")) {
    if (naming(path, source, node, deleted) !== "file") continue;
    const lines = ownLines(writer.text, node.from, node.to);
    writer.change(lines?.from ?? node.from, lines?.to ?? node.to, "");
    return say("deleted.export", { file: source.string(node.getChild("String")) ?? "" });
  }
  const locals = new Set(importsOfDeleted(path, source, deleted).flatMap(({ locals }) => locals));
  for (const declared of classes(source)) {
    const module = decoratorSettings(declared.decorators, "Module", source);
    if (module?.object?.name === "ObjectExpression") {
      const done = undoInModule(writer, module.object, locals, emptied, declared.name ?? "");
      if (done !== undefined) return done;
    }
    if (decoratorSettings(declared.decorators, "Controller", source) && declared.body) {
      const done = undoRoute(writer, declared.body, locals);
      if (done !== undefined) return done;
    }
  }
  return undefined;
}

/** One name of the file deleted taken out of the lists of a module, or a list it emptied. */
function undoInModule(
  writer: Writer,
  object: SyntaxNode,
  locals: ReadonlySet<string>,
  emptied: Set<string>,
  className: string,
) {
  const { source } = writer;
  const properties = propertiesOf(object);
  for (const property of properties) {
    const key = keyOf(source, property);
    const list = valueOf(property);
    if (key === undefined || !MODULE_LISTS.has(key) || list?.name !== "ArrayExpression") continue;
    const items = itemsOf(list);
    const own = `${className}:${key}`;
    if (items.length === 0) {
      // A list this deletion emptied: it goes, as a creation made it when there was none.
      if (!emptied.has(own)) continue;
      removeAmong(writer, property, properties);
      return WITH_ITS_LAST;
    }
    for (const item of items) {
      if (item.name === "VariableName" && locals.has(source.of(item))) {
        if (items.length === 1) emptied.add(own);
        removeAmong(writer, item, items);
        return say("deleted.item", { name: source.of(item), key });
      }
      if (key !== "imports" || item.name !== "CallExpression") continue;
      const done = undoInFeature(writer, item, items, locals, emptied, `${className}:events`);
      if (done !== undefined) {
        if (items.length === 1 && done.callGone) emptied.add(own);
        return done.words;
      }
    }
  }
  return undefined;
}

/**
 * An event of the file deleted taken out of `WorkflowsModule.forFeature({ events })`, or the call
 * itself once this deletion emptied its events.
 */
function undoInFeature(
  writer: Writer,
  call: SyntaxNode,
  items: readonly SyntaxNode[],
  locals: ReadonlySet<string>,
  emptied: Set<string>,
  own: string,
) {
  const { source } = writer;
  if (source.path(calleeOf(call))?.at(-1) !== "forFeature") return undefined;
  const [options] = argumentsOf(call);
  if (options?.name !== "ObjectExpression") return undefined;
  const events = propertiesOf(options).find((property) => keyOf(source, property) === "events");
  const list = events && valueOf(events);
  if (list?.name !== "ArrayExpression") return undefined;
  const declared = itemsOf(list);
  if (declared.length === 0) {
    if (!emptied.has(own)) return undefined;
    removeAmong(writer, call, items);
    return { words: WITH_ITS_LAST, callGone: true };
  }
  const event = declared.find(
    (item) => item.name === "VariableName" && locals.has(source.of(item)),
  );
  if (!event) return undefined;
  if (declared.length === 1) emptied.add(own);
  removeAmong(writer, event, declared);
  return { words: say("deleted.event", { name: source.of(event) }), callGone: false };
}

/**
 * A route of a controller that does nothing but run a workflow of the file deleted, as a creation
 * writes it: `return this.workflows.run(CreateOrderWorkflow, body);`. One that does more stays.
 */
function undoRoute(writer: Writer, body: SyntaxNode, locals: ReadonlySet<string>) {
  const { source } = writer;
  for (const member of body.getChildren("MethodDeclaration")) {
    const statements = member.getChild("Block") ? children(member.getChild("Block")!) : [];
    const [only] = statements;
    if (statements.length !== 1 || only?.name !== "ReturnStatement") continue;
    const call = only.getChild("CallExpression");
    if (!call || pathOf(calleeOf(call), source)?.at(-1) !== "run") continue;
    const [workflow] = argumentsOf(call);
    if (workflow?.name !== "VariableName" || !locals.has(source.of(workflow))) continue;
    const name = member.getChild("PropertyDefinition");
    removeMember(writer, member);
    return say("deleted.route", { name: name ? source.of(name) : source.of(workflow) });
  }
  return undefined;
}

/** A member of a class taken out, its decorators with it, and the blank line that set it apart. */
function removeMember(writer: Writer, member: SyntaxNode) {
  const { text } = writer;
  const lines = ownLines(text, member.from, member.to);
  if (!lines) {
    writer.change(member.from, member.to, "");
    return;
  }
  let { from } = lines;
  // The blank line before it, else the one after.
  const before = text.lastIndexOf("\n", from - 2) + 1;
  if (from > 0 && text.slice(before, from).trim() === "") from = before;
  else if (text.slice(lines.to, text.indexOf("\n", lines.to) + 1).trim() === "") {
    writer.change(from, text.indexOf("\n", lines.to) + 1, "");
    return;
  }
  writer.change(from, lines.to, "");
}

/** The lines of a file that still name the file deleted: what reads an import of it, or the import. */
function mentionsIn(path: string, text: string, deleted: DeletedFile) {
  const source = sourceOf(text);
  const read = reads(source);
  const lines = new Set<number>();
  for (const { declaration, locals } of importsOfDeleted(path, source, deleted)) {
    const found = read.filter((node) => locals.includes(source.of(node)));
    if (found.length === 0) lines.add(source.line(declaration.from));
    for (const node of found) lines.add(source.line(node.from));
  }
  // What re-exports it still: in a file this deletion does not change.
  for (const node of source.top.getChildren("ExportDeclaration")) {
    if (naming(path, source, node, deleted) === "file") lines.add(source.line(node.from));
  }
  const all = text.split("\n");
  return [...lines]
    .toSorted((a, b) => a - b)
    .map((line) => ({ line, text: (all[line - 1] ?? "").trim() }));
}

/**
 * The file at `path` once the file `deleted` is gone: what creating it wrote here taken out, with
 * the imports only that read, and the lines that still name it. Not formatted: the editor formats
 * what it saves, and reads it again for the lines.
 */
export function afterDeletion(path: string, text: string, deleted: DeletedFile): FileAfterDeletion {
  if (!readsImports(path)) return { text, undone: [], mentions: [], emptied: false };
  const undone: string[] = [];
  const emptied = new Set<string>();
  let next = text;
  // One at a time, each read again: two taken out of one list would overlap.
  for (;;) {
    const writer = new Writer(path, next);
    const words = undoOne(writer, path, deleted, emptied);
    if (words === undefined) break;
    next = applyChanges(next, writer.changes);
    if (words !== WITH_ITS_LAST) undone.push(words);
  }
  if (next !== text) {
    // The names the code no longer reads, read before: their imports go.
    const before = new Set(reads(sourceOf(text)).map((node) => text.slice(node.from, node.to)));
    const writer = new Writer(path, next);
    const still = new Set(reads(writer.source).map((node) => writer.source.of(node)));
    dropImports(writer, new Set([...before].filter((name) => !still.has(name))));
    next = applyChanges(next, writer.changes);
    // An import taken out from between two blank lines leaves them together: one is enough, in a
    // file that had none such.
    if (!/\n\s*\n\s*\n/.test(text)) next = next.replace(/\n(?:[ \t]*\n){2,}/g, "\n\n");
  }
  const mentions = mentionsIn(path, next, deleted);
  return { text: next, undone, mentions, emptied: next !== text && onlyAnEmptyController(next) };
}

/**
 * Whether a file holds only imports and one controller with no member but its constructor: no
 * route, no field, nothing else declared beside it.
 */
function onlyAnEmptyController(text: string) {
  const source = sourceOf(text);
  const found = classes(source);
  const [controller] = found;
  if (found.length !== 1 || !controller?.body) return false;
  if (!decoratorSettings(controller.decorators, "Controller", source)) return false;
  const members = children(controller.body);
  const constructorOnly = members.every(
    (member) =>
      member.name === "MethodDeclaration" &&
      source.of(member.getChild("PropertyDefinition") ?? member) === "constructor",
  );
  if (!constructorOnly) return false;
  // Its decorators may stand before `export`, apart from the class in the tree.
  const from = Math.min(controller.node.from, ...controller.decorators.map((node) => node.from));
  return children(source.top).every(
    (node) =>
      node.name === "ImportDeclaration" || (node.from >= from && node.to <= controller.node.to),
  );
}
