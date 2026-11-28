import type { SyntaxNode } from "@lezer/common";

import { argumentsOf, awaited, children, Source } from "./syntax";
import type { ScopeName } from "./types";
import { calleeOf, pathOf } from "./workflow";

// The names a value can refer to at a place of a workflow (V3-valeur, « Référence »): what its
// function takes, what the code declares before that place in the blocks around it, and what the
// file imports or declares at its top. A step written as a method sees its own parameters, not
// what `run` declares.

/**
 * The names the code may read at `offset` of a workflow's file: what the function there takes,
 * and what the blocks around it declare before it, in the order of the text; then what the file
 * imports and declares at its top (`module`), in the order of the text too.
 */
export function namesAt(text: string, offset: number): ScopeName[] {
  return scopeAt(new Source(text), offset);
}

/** Where a part may read the names of: the blocks, loops and functions around it, the file. */
export function scopeAt(source: Source, offset: number): ScopeName[] {
  const found: (ScopeName & { from: number })[] = [];
  const seen = new Set<string>();
  const add: Add = (name, origin, from, details = {}) => {
    // An inner name hides an outer one of the same name.
    if (seen.has(name)) return;
    seen.add(name);
    found.push({ name, origin, ...details, from });
  };
  // A name a block declares later hides an outer one there too: reading it would throw.
  const hide = (name: string) => seen.add(name);
  // In the order of the text: the input first, then what each part declares; the file last.
  const ordered = () => {
    const own = found.toSorted((a, b) => a.from - b.from);
    for (const { name, from } of moduleNames(source)) add(name, "module", from);
    return [...own, ...found.filter((name) => name.origin === "module")].map(
      ({ from: _from, ...name }) => name,
    );
  };
  for (let node: SyntaxNode | null = source.top.resolveInner(offset, 1); node; node = node.parent) {
    switch (node.name) {
      case "Block":
        declaredIn(node, offset, source, add, hide);
        break;
      case "ForStatement": {
        const spec =
          node.getChild("ForOfSpec") ?? node.getChild("ForInSpec") ?? node.getChild("ForSpec");
        const body = node.lastChild;
        if (!spec || !body || offset < body.from) break;
        // `for (let i = 0, m = 1; …)` declares as a statement does; `for (const x of …)` its item.
        const declaration = spec.getChild("VariableDeclaration");
        const declared = declaration
          ? declarators(declaration).flatMap(({ binding, type }) =>
              bindings(binding).map((definition) => ({
                definition,
                type: definition === binding ? type : undefined,
              })),
            )
          : bindings(spec).map((definition) => ({ definition, type: undefined }));
        for (const { definition, type } of declared) {
          add(source.of(definition), "loop", definition.from, typed(type, source));
        }
        break;
      }
      case "CatchClause": {
        const block = node.getChild("Block");
        const caught = node.getChild("VariableDefinition");
        if (caught && block && offset >= block.from)
          add(source.of(caught), "variable", caught.from);
        break;
      }
      case "ArrowFunction":
      case "FunctionExpression":
      case "FunctionDeclaration":
      case "Property": {
        // A property is a function when it is a method: `async run(_ctx, input) {}`.
        if (!node.getChild("ParamList")) break;
        const run = isDefinedRun(node, source);
        // `run(ctx, input)` of `defineWorkflow`: the engine gives its context first.
        parameters(node, source, add, run ? 1 : -1);
        // Nothing outside it is the workflow's but the file.
        if (run) return ordered();
        break;
      }
      case "MethodDeclaration":
        // A method sees its own parameters, then the class: nothing of `run`.
        parameters(
          node,
          source,
          add,
          source.of(node.getChild("PropertyDefinition") ?? node) === "run" ? 0 : -1,
        );
        return ordered();
    }
  }
  return ordered();
}

type Add = (
  name: string,
  origin: ScopeName["origin"],
  from: number,
  details?: { type?: string; whole?: true },
) => void;

/** The type a node is annotated with, as {@link ScopeName} gives it: `string`. */
const typed = (annotation: SyntaxNode | undefined, source: Source) =>
  annotation ? { type: source.of(annotation).replace(/^:\s*/, "") } : {};

/** `run: async (ctx, input) => …` or `async run(ctx, input) {}` in `defineWorkflow({ … })`. */
function isDefinedRun(fn: SyntaxNode, source: Source) {
  const property = fn.name === "Property" ? fn : fn.parent;
  if (property?.name !== "Property" || source.entry(property)?.key !== "run") return false;
  const object = property.parent;
  const call = object?.parent?.parent;
  if (object?.name !== "ObjectExpression" || call?.name !== "CallExpression") return false;
  return (
    argumentsOf(call)[0]?.from === object.from &&
    source.path(calleeOf(call))?.join(".") === "defineWorkflow"
  );
}

/** Whether a node binds names: a name, or a pattern of names. */
const BINDS = new Set(["VariableDefinition", "ObjectPattern", "ArrayPattern"]);

/** The parameters of a function; the one at `input` is the input of `run` (-1: none). */
function parameters(fn: SyntaxNode, source: Source, add: Add, input: number) {
  const list = fn.getChild("ParamList");
  if (!list) return;
  // Only what binds counts: not a type, nor a default value.
  let index = -1;
  for (let parameter = list.firstChild; parameter; parameter = parameter.nextSibling) {
    if (parameter.name === "Equals") {
      // What follows is a default value, not a parameter.
      parameter = parameter.nextSibling ?? parameter;
      continue;
    }
    if (!BINDS.has(parameter.name)) continue;
    index += 1;
    const origin = index === input ? "input" : "parameter";
    if (parameter.name === "VariableDefinition") {
      const annotation =
        parameter.nextSibling?.name === "TypeAnnotation" ? parameter.nextSibling : undefined;
      add(source.of(parameter), origin, parameter.from, {
        ...typed(annotation, source),
        // The whole input: its fields are `input.<field>`.
        ...(origin === "input" ? { whole: true as const } : {}),
      });
      continue;
    }
    for (const definition of bindings(parameter)) {
      add(source.of(definition), origin, definition.from);
    }
  }
}

/**
 * The names a binding or a pattern binds: `[x, { y, z: [w] }]` binds x, y and w. What follows an
 * `=` in it is a default value: names there are not bound.
 */
function bindings(node: SyntaxNode): SyntaxNode[] {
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

/** Each declarator of a declaration, as written: what it binds, its type, the value it gives. */
function declarators(declaration: SyntaxNode) {
  const found: { binding: SyntaxNode; type?: SyntaxNode; value?: SyntaxNode }[] = [];
  let value = false;
  for (const child of children(declaration)) {
    const current = found.at(-1);
    if (child.name === "Equals") value = true;
    else if (value) {
      if (current) current.value = child;
      value = false;
    } else if (BINDS.has(child.name)) found.push({ binding: child });
    else if (child.name === "TypeAnnotation" && current) current.type = child;
  }
  return found;
}

/**
 * What a block declares for `offset`: the statements before it, with what they hold; a function
 * it declares anywhere (it is there from the start of the block). A name declared at or after
 * `offset` hides the outer one of the same name.
 */
function declaredIn(
  block: SyntaxNode,
  offset: number,
  source: Source,
  add: Add,
  hide: (name: string) => void,
) {
  const statements = children(block);
  for (const statement of statements) {
    if (statement.name !== "FunctionDeclaration") continue;
    const name = statement.getChild("VariableDefinition");
    if (name) add(source.of(name), "variable", name.from);
  }
  // The last declaration first: it hides an earlier one of the same name.
  for (const statement of statements.filter((one) => one.to <= offset).toReversed()) {
    if (statement.name === "ClassDeclaration") {
      const name = statement.getChild("VariableDefinition");
      if (name) add(source.of(name), "variable", name.from);
      continue;
    }
    if (statement.name !== "VariableDeclaration") continue;
    for (const { binding, type, value } of declarators(statement)) {
      const origin = originOf(value, source);
      for (const definition of bindings(binding)) {
        add(
          source.of(definition),
          origin,
          definition.from,
          definition === binding ? typed(type, source) : {},
        );
      }
    }
  }
  // Then what the block declares after: it hides an outer name, not an earlier one of the block.
  // A same name declared again in a block can only be a `var`, which holds its value until then.
  for (const statement of statements) {
    if (statement.to <= offset) continue;
    for (const name of declaredBy(statement)) hide(source.of(name));
  }
}

/** The names a statement of a block declares: a variable declaration, a class. */
function declaredBy(statement: SyntaxNode): SyntaxNode[] {
  if (statement.name === "ClassDeclaration") {
    const name = statement.getChild("VariableDefinition");
    return name ? [name] : [];
  }
  if (statement.name !== "VariableDeclaration") return [];
  return declarators(statement).flatMap(({ binding }) => bindings(binding));
}

/**
 * What a file imports and declares at its top, in the order of the text: known to all of it,
 * initialised before a run starts. Its types are left out: no value reads them.
 */
function moduleNames(source: Source): { name: string; from: number }[] {
  const found: SyntaxNode[] = [];
  for (const statement of children(source.top)) {
    const node =
      statement.name === "ExportDeclaration"
        ? (children(statement).find((child) => child.name.endsWith("Declaration")) ?? statement)
        : statement;
    switch (node.name) {
      case "ImportDeclaration":
        // `import type { … }`, and `type X` or `type X as Y` in braces, import types.
        if (node.getChild("type")) break;
        found.push(...importedValues(node));
        break;
      case "VariableDeclaration":
        found.push(...declarators(node).flatMap(({ binding }) => bindings(binding)));
        break;
      case "FunctionDeclaration":
      case "ClassDeclaration": {
        const name = node.getChild("VariableDefinition");
        if (name) found.push(name);
        break;
      }
      case "EnumDeclaration": {
        const name = node.getChild("TypeDefinition");
        if (name) found.push(name);
        break;
      }
    }
  }
  return found.map((node) => ({ name: source.of(node), from: node.from }));
}

/**
 * The names an import binds that are values: a specifier that starts with `type` binds a type,
 * up to the next comma or the closing brace (`type A as B` binds the type B).
 */
function importedValues(declaration: SyntaxNode): SyntaxNode[] {
  const found: SyntaxNode[] = [];
  const walk = (node: SyntaxNode) => {
    let typeOnly = false;
    // Every child, the commas and braces too: they end a specifier.
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.name === "type") typeOnly = true;
      else if (child.name === "," || child.name === "}") typeOnly = false;
      else if (child.name === "VariableDefinition") {
        if (!typeOnly) found.push(child);
      } else walk(child);
    }
  };
  walk(declaration);
  return found;
}

/** What a declaration holds: the result of a step, an event waited for, or any value. */
function originOf(value: SyntaxNode | undefined, source: Source): ScopeName["origin"] {
  const call = awaited(value);
  if (call?.name !== "CallExpression") return "variable";
  const callee = pathOf(calleeOf(call), source);
  if (callee?.[0] === "this" || callee?.[0] === "step") return "step";
  if (callee?.[0] === "waitFor") return "wait";
  return "variable";
}
