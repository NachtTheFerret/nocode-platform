import type { SyntaxNode } from "@lezer/common";

import { checkIdentifier, refuse, same, type Writer } from "./edit-writer";
import type { WorkflowIn } from "./read-file";
import { children, findAll } from "./syntax";
import type { KeyedNode } from "./types";
import { walkOutline } from "./workflow";

// The names the writer gives: a method, a variable, a key. Each must be free where it goes, or the
// file would not compile, or the engine would number a key again.

/** The names a declaration declares, those of the functions in its value aside. */
export function declaredBy(writer: Writer, declaration: SyntaxNode) {
  const inValue = (node: SyntaxNode) => {
    for (let parent = node.parent; parent && !same(parent, declaration); parent = parent.parent) {
      if (["ArrowFunction", "FunctionExpression", "ClassExpression"].includes(parent.name)) {
        return true;
      }
    }
    return false;
  };
  return findAll(declaration, (node) => node.name === "VariableDefinition" && !inValue(node)).map(
    (node) => writer.source.of(node),
  );
}

/** The names the file declares at its top: its variables, classes and functions. */
export function declaredNames(writer: Writer) {
  const names = new Set<string>();
  for (const statement of children(writer.source.top)) {
    const node =
      statement.name === "ExportDeclaration"
        ? (children(statement).find((child) => child.name.endsWith("Declaration")) ?? statement)
        : statement;
    if (node.name === "VariableDeclaration") {
      for (const name of declaredBy(writer, node)) names.add(name);
    } else if (node.name === "ClassDeclaration" || node.name === "FunctionDeclaration") {
      const name = node.getChild("VariableDefinition");
      if (name) names.add(writer.source.of(name));
    }
  }
  return names;
}

/** The names an import binds: those of its braces, its default one, its namespace. */
export function importedBy(declaration: SyntaxNode) {
  const group = declaration.getChild("ImportGroup");
  return [
    ...(group ? group.getChildren("VariableDefinition") : []),
    ...declaration.getChildren("VariableDefinition"),
  ];
}

/** Every name the file binds at its top: what it imports, and what it declares. */
function moduleNames(writer: Writer) {
  const names = declaredNames(writer);
  for (const declaration of writer.source.top.getChildren("ImportDeclaration")) {
    for (const name of importedBy(declaration)) names.add(writer.source.of(name));
  }
  return names;
}

/**
 * The variables code at `scope` sees, up to `run` and its parameters: those declared in each
 * block around it, wherever in the block, a loop's own, a catch's error.
 */
function visibleNames(writer: Writer, scope: SyntaxNode, run: SyntaxNode) {
  const names = new Set<string>();
  const add = (nodes: SyntaxNode[]) => {
    for (const node of nodes) names.add(writer.source.of(node));
  };
  const definitions = (node: SyntaxNode | null) =>
    node ? findAll(node, (child) => child.name === "VariableDefinition") : [];
  for (let node: SyntaxNode | null = scope; node; node = node.parent) {
    if (node.name === "Block") {
      for (const statement of children(node)) {
        if (statement.name === "VariableDeclaration") {
          for (const name of declaredBy(writer, statement)) names.add(name);
        } else if (
          statement.name === "FunctionDeclaration" ||
          statement.name === "ClassDeclaration"
        ) {
          add(statement.getChildren("VariableDefinition"));
        }
      }
    }
    if (node.name === "ForStatement") {
      add(
        definitions(
          node.getChild("ForOfSpec") ?? node.getChild("ForInSpec") ?? node.getChild("ForSpec"),
        ),
      );
    }
    if (node.name === "CatchClause") add(node.getChildren("VariableDefinition"));
    add(definitions(node.getChild("ParamList")));
    if (same(node, run)) break;
  }
  return names;
}

/**
 * The variables code at `scope` sees in the functions and blocks around it, the file's own aside:
 * those of each block, wherever in it (one declared after `scope` hides the file's too), the
 * parameters of each function, a loop's own, a catch's error.
 */
export function localNames(writer: Writer, scope: SyntaxNode) {
  return visibleNames(writer, scope, writer.source.top);
}

/** A variable a new part declares: free in the file and where it goes. */
export function checkVariable(
  writer: Writer,
  name: string,
  scope: SyntaxNode,
  run: SyntaxNode,
  imported: string[],
) {
  checkIdentifier(name);
  if (moduleNames(writer).has(name) || imported.includes(name)) {
    refuse(`${name} est déjà un nom du fichier.`);
  }
  if (visibleNames(writer, scope, run).has(name)) refuse(`run a déjà une variable ${name}.`);
}

/**
 * The names the members of a class take: its methods, its fields, the fields its constructor
 * declares (`private readonly db: Db`), and `constructor`.
 */
function memberNames(writer: Writer, body: SyntaxNode) {
  const names = new Set(["constructor"]);
  for (const member of children(body)) {
    if (member.name !== "MethodDeclaration" && member.name !== "PropertyDeclaration") continue;
    const name = member.getChild("PropertyDefinition");
    if (!name) continue;
    names.add(writer.source.of(name));
    if (writer.source.of(name) !== "constructor") continue;
    let declares = false;
    for (const parameter of children(member.getChild("ParamList") ?? member)) {
      if (parameter.name === "Privacy" || parameter.name === "readonly") declares = true;
      else if (parameter.name === "VariableDefinition") {
        if (declares) names.add(writer.source.of(parameter));
        declares = false;
      }
    }
  }
  return names;
}

/** A new name for a method of the class of a workflow: free among its members. */
export function checkMethodName(writer: Writer, workflow: WorkflowIn, name: string) {
  checkIdentifier(name);
  if (workflow.klass.methods.has(name)) refuse(`La classe a déjà une méthode ${name}.`);
  if (workflow.body && memberNames(writer, workflow.body).has(name)) {
    refuse(`La classe a déjà un membre ${name}.`);
  }
}

/**
 * What comes before the key of a part in its full key, the block of keys it is in: `shipping.`
 * for `shipping.label#2`, `""` in `run` itself.
 */
export function prefixOf(node: KeyedNode) {
  const base = node.fullKey.replace(/#\d+$/, "");
  return base.endsWith(node.key) ? base.slice(0, base.length - node.key.length) : base;
}

/**
 * The block of keys a part written at `offset` would be in: that of the innermost group around
 * it, or `run` itself. A `try`, an `if` or a loop opens none: their parts keep the keys of theirs.
 */
export function prefixAt(workflow: WorkflowIn, offset: number) {
  let inner: KeyedNode | undefined;
  walkOutline(workflow.indexed.outline, (node) => {
    if (node.kind !== "group" || !(node.at.from < offset && offset < node.at.to)) return;
    if (!inner || node.at.from >= inner.at.from) inner = node;
  });
  return inner ? `${inner.fullKey}.` : "";
}

/**
 * A new key must not be that of another part of the same block of keys (`prefixes`, one for
 * each place the part is at; `renamed`, the part itself when it is renamed): the engine would
 * number one of them again, and the journal would no longer match them.
 */
export function checkSiblings(
  workflow: WorkflowIn,
  name: string,
  prefixes: readonly string[],
  renamed: (node: KeyedNode) => boolean = () => false,
) {
  let taken = false;
  walkOutline(workflow.indexed.outline, (node) => {
    if ("key" in node && node.key === name && !renamed(node)) {
      taken ||= prefixes.includes(prefixOf(node));
    }
  });
  if (taken) refuse(`Une autre partie de ce bloc s'appelle déjà ${name}.`);
}

/** The blocks of keys of the parts `which` picks. */
export function prefixesOf(workflow: WorkflowIn, which: (node: KeyedNode) => boolean) {
  const prefixes: string[] = [];
  walkOutline(workflow.indexed.outline, (node) => {
    if ("key" in node && which(node)) prefixes.push(prefixOf(node));
  });
  return prefixes;
}
