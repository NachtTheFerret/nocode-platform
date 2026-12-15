import type { SyntaxNode } from "@lezer/common";

import {
  argumentsOf,
  awaited,
  BINDS,
  bindings,
  boundBy,
  children,
  findAll,
  importedBy,
  inlineType,
  type Source,
  sourceOf,
  topDeclarations,
  TYPE_DECLARATIONS,
  VALUE_DECLARATIONS,
} from "./syntax";
import type { ScopeName } from "./types";
import { calleeOf, pathOf } from "./workflow";

// The names a value can refer to at a place of a workflow (V3-valeur, « Référence »): what its
// function takes, what the code declares before that place in the blocks around it, and what the
// file imports or declares at its top. A step written as a method sees its own parameters, not
// what `run` declares: what `run` has where it calls the step can be passed to it (`passed`, test
// of 2026-12-13, J13), as the engine wants it, a parameter of its method and an argument of its
// call; the writer passes it once a value reads it (edit-pass.ts).

/**
 * The names a value may read at `offset` of a workflow's file: what the function there takes,
 * and what the blocks around it declare before it, in the order of the text; then those it can be
 * given (`passed`): at the call of its step (`call`), what `run` has there, and the input of `run`
 * when it takes none yet; then what the file imports and declares at its top (`module`), in the
 * order of the text too.
 */
export function namesAt(text: string, offset: number, call?: number): ScopeName[] {
  return reachableAt(sourceOf(text), offset, call);
}

/** {@link namesAt} on a file already read: the names in scope, then those that can be passed. */
export function reachableAt(source: Source, offset: number, call?: number): ScopeName[] {
  const own = scopeAt(source, offset);
  const known = new Set(own.map((name) => name.name));
  const passed = passableAt(source, offset, call)
    .filter((name) => name.passAs !== undefined && !name.conflict && !known.has(name.name))
    .map(({ passAs: _passAs, conflict: _conflict, missing: _missing, ...name }): ScopeName => ({
      ...name,
      passed: true,
    }));
  const file = own.findIndex((name) => name.origin === "module");
  return file === -1 ? [...own, ...passed] : [...own.slice(0, file), ...passed, ...own.slice(file)];
}

/** Where a part may read the names of: the blocks, loops and functions around it, the file. */
export function scopeAt(source: Source, offset: number): ScopeName[] {
  return declaredAt(source, offset).map(({ value: _value, ...name }) => name);
}

/** {@link scopeAt}, each name with the value its declaration gives it, when it gives one. */
function declaredAt(source: Source, offset: number): (ScopeName & { value?: SyntaxNode })[] {
  const found: (ScopeName & { from: number; value?: SyntaxNode })[] = [];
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
  details?: { type?: string; whole?: true; value?: SyntaxNode },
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
          // What the name holds, for the type it is passed to a step with: the whole value only.
          definition === binding ? { ...typed(type, source), ...(value ? { value } : {}) } : {},
        );
      }
    }
  }
  // Then what the block declares after: it hides an outer name, not an earlier one of the block.
  // A same name declared again in a block can only be a `var`, which holds its value until then.
  for (const statement of statements) {
    if (statement.to <= offset) continue;
    for (const name of hiddenBy(statement)) hide(source.of(name));
  }
}

/** The names a later statement of a block hides: those a variable declaration or a class binds. */
const hiddenBy = (statement: SyntaxNode) =>
  statement.name === "VariableDeclaration" || statement.name === "ClassDeclaration"
    ? boundBy(statement)
    : [];

/**
 * What a file imports and declares at its top, in the order of the text: known to all of it,
 * initialised before a run starts. Its types are left out: no value reads them. Its declarations
 * are read as the writer reads them (`topDeclarations`): a name offered here is one it refuses.
 */
function moduleNames(source: Source): { name: string; from: number }[] {
  const imported = source.top
    .getChildren("ImportDeclaration")
    // `import type { … }`, and `type X` or `type X as Y` in braces, import types.
    .filter((node) => !node.getChild("type"))
    .flatMap((node) => importedBy(node).filter((name) => !inlineType(name)));
  const declared = topDeclarations(source)
    .filter(({ declared }) => VALUE_DECLARATIONS.has(declared.name))
    .flatMap(({ bound }) => bound);
  return [...imported, ...declared]
    .toSorted((a, b) => a.from - b.from)
    .map((node) => ({ name: source.of(node), from: node.from }));
}

/**
 * The names of a file's top no value of a part reads, which a list of values leaves out (K13):
 * what a package gives (`Step`, `z`, the engine, the tables), a class, a function, a schema, a
 * workflow or a module of another file, and what only a decorator is given (a token to inject).
 * What is left is data: a constant of the file, or one the project shares; and the events it
 * imports, which a value may name. Typed, any of them still is a reference.
 */
export function toolNames(text: string): Set<string> {
  const source = sourceOf(text);
  const { top } = source;
  const tools = new Set<string>();
  for (const declaration of top.getChildren("ImportDeclaration")) {
    const module = source.string(declaration.getChild("String")) ?? "";
    if (/^(?:[.#])/.test(module) && !/\.(?:workflow|functions|module|service)$/.test(module)) {
      continue;
    }
    for (const name of importedBy(declaration)) tools.add(source.of(name));
  }
  for (const { declared, names } of topDeclarations(source)) {
    // `z.object({ … })`, `defineWorkflow({ … })`: what the code is made of, not what it handles.
    const made =
      declared.name === "VariableDeclaration" &&
      declarators(declared).some(({ value }) => {
        let node: SyntaxNode | null | undefined = value;
        while (node?.name === "CallExpression" || node?.name === "MemberExpression") {
          node = node.firstChild;
        }
        return node?.name === "VariableName" && /^(?:z|define[A-Z]\w*)$/.test(source.of(node));
      });
    if (made || declared.name === "ClassDeclaration" || declared.name === "FunctionDeclaration") {
      for (const name of names) tools.add(name);
    }
  }
  for (const decorator of findAll(top, (node) => node.name === "Decorator")) {
    for (const name of findAll(decorator, (node) => node.name === "VariableName")) {
      tools.add(source.of(name));
    }
  }
  return tools;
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

/**
 * A name a step can be given at its call: its type as its parameter takes it (none: it cannot be
 * given one), whether its method already has that name (`conflict`), and whether it is the input
 * `run` does not take yet (`missing`).
 */
export interface Passable extends ScopeName {
  passAs?: string;
  conflict?: true;
  missing?: true;
}

/** The workflow class around `offset`: its method there, its `run`, its name. */
export function stepPlaceAt(source: Source, offset: number) {
  let method: SyntaxNode | null = source.top.resolveInner(offset, 1);
  while (method && method.name !== "MethodDeclaration") method = method.parent;
  const body = method?.parent;
  if (!method || body?.name !== "ClassBody") return undefined;
  const run = body
    .getChildren("MethodDeclaration")
    .find((node) => methodNameOf(node, source) === "run");
  if (!run) return undefined;
  const className = body.parent?.getChild("VariableDefinition");
  return {
    method,
    run,
    body,
    name: methodNameOf(method, source),
    className: className ? source.of(className) : undefined,
  };
}

const methodNameOf = (method: SyntaxNode, source: Source) => {
  const name = method.getChild("PropertyDefinition");
  return name ? source.of(name) : undefined;
};

/**
 * The calls of the step `name` in its class: `this.name(…)`, what gives it its arguments. The
 * engine calls a step that undoes another: none for it.
 */
export function callsOfStep(body: SyntaxNode, name: string, source: Source) {
  return findAll(body, (node) => node.name === "CallExpression").filter((call) => {
    const path = pathOf(calleeOf(call), source);
    return path?.length === 2 && path[0] === "this" && path[1] === name;
  });
}

/**
 * What a value at `offset` can be given that it does not see (J13): in a step written as a
 * method, what `run` has at `call` (the start of the call of that step); in a workflow class,
 * the input of `run` when it takes none and the file declares its type `Input`, as « Nouveau
 * workflow » writes it (`run` takes its input once a value reads it: unused, the lint of the app
 * warns of it).
 */
export function passableAt(source: Source, offset: number, call?: number): Passable[] {
  const place = stepPlaceAt(source, offset);
  if (!place) return [];
  const { method, run, body, name, className } = place;
  const list = run.getChild("ParamList");
  const takesNone = !list || !children(list).some((parameter) => BINDS.has(parameter.name));
  const declaresInput = topDeclarations(source).some(
    ({ declared, names }) => TYPE_DECLARATIONS.has(declared.name) && names.includes("Input"),
  );
  const input: Passable[] =
    takesNone && declaresInput
      ? [
          {
            name: "input",
            origin: "input",
            type: "Input",
            whole: true,
            passAs: "Input",
            missing: true,
          },
        ]
      : [];
  if (method.from === run.from) {
    return scopeAt(source, offset).some((known) => known.name === "input") ? [] : input;
  }
  if (call === undefined || name === undefined || call < run.from || call > run.to) return [];
  const called = callsOfStep(body, name, source).find((node) => node.from === call);
  if (!called) return [];
  const own = new Set(
    findAll(method, (node) => node.name === "VariableDefinition").map((node) => source.of(node)),
  );
  const found: Passable[] = [];
  for (const { value, ...known } of declaredAt(source, call)) {
    if (known.origin === "module") continue;
    const passAs = known.type ?? resultType(value, source, className);
    found.push({
      ...known,
      ...(passAs === undefined ? {} : { passAs }),
      ...(own.has(known.name) ? { conflict: true as const } : {}),
    });
  }
  const missing = input.filter((name) => !found.some((known) => known.name === name.name));
  return [
    ...missing.map((name) => (own.has(name.name) ? { ...name, conflict: true as const } : name)),
    ...found,
  ];
}

/**
 * The type of what a step or a function gave, from its method: `Awaited<ReturnType<
 * XWorkflow["label"]>>` for `await this.label(…)`. None for anything else, nor for a class with
 * no name.
 */
function resultType(value: SyntaxNode | undefined, source: Source, className: string | undefined) {
  const call = awaited(value);
  if (call?.name !== "CallExpression" || className === undefined) return undefined;
  const path = pathOf(calleeOf(call), source);
  if (!path || path[0] !== "this" || path.length < 2) return undefined;
  const members = path
    .slice(1)
    .map((member) => `[${JSON.stringify(member)}]`)
    .join("");
  return `Awaited<ReturnType<${className}${members}>>`;
}
