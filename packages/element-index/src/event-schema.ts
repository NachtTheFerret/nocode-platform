import type { SyntaxNode } from "@lezer/common";

import { children, findAll, readsName, type Source, within } from "./syntax";

// What a workflow file builds on the schema of the event that starts a workflow (`old.schema`):
// the types it declares on it, the code built on those in turn, and whether `run` takes its input
// typed on it. The reader says from them whether the event can change (`inputOf`); the writer
// changes it with them, or refuses.

/** Whether a name is the `old` of `old.schema`. */
export function schemaOf(source: Source, node: SyntaxNode, old: string) {
  const member = node.parent;
  return (
    node.name === "VariableName" &&
    member?.name === "MemberExpression" &&
    member.firstChild?.from === node.from &&
    source.path(member)?.join(".") === `${old}.schema`
  );
}

/** What declares a type at the top of a file, with its name in a `TypeDefinition`. */
const TYPE_DECLARATIONS = new Set(["TypeAliasDeclaration", "InterfaceDeclaration"]);

/**
 * The types the file declares at its top, aliases or interfaces, exported or not, on the old
 * event (`type Input = z.output<typeof old.schema>`): their names, and their places, where
 * `old.schema` follows the new event. Those built on them in turn are {@link builtOn}'s.
 */
export function typesOn(source: Source, old: string) {
  const names = new Set<string>();
  const ranges: { from: number; to: number }[] = [];
  for (const node of children(source.top)) {
    const declared =
      node.name === "ExportDeclaration"
        ? (node.getChild("TypeAliasDeclaration") ?? node.getChild("InterfaceDeclaration"))
        : node;
    const definition = declared?.getChild("TypeDefinition");
    if (!declared || !TYPE_DECLARATIONS.has(declared.name) || !definition) continue;
    const reads = findAll(
      declared,
      (read) => read.name === "VariableName" && source.of(read) === old,
    );
    if (reads.length === 0) continue;
    names.add(source.of(definition));
    ranges.push({ from: declared.from, to: declared.to });
  }
  return { names, ranges };
}

/** What declares a value at the top of a file, with its name in a `VariableDefinition`. */
const VALUE_DECLARATIONS = new Set([
  "FunctionDeclaration",
  "ClassDeclaration",
  "VariableDeclaration",
]);

/**
 * The names declared at the top of the file, out of `workflows`, built on `names` (the types the
 * file builds on the old event, and what else changes type with them), `names` among them: a type
 * or an interface that reads one (`type Item = Input["items"][number]`, `interface Context {
 * input: Input }`), a function, a constant or a class (`function amountOf(input: Input)`), and
 * what reads those in turn (`const twice = () => amountOf(…)`), in any order. Their type changes
 * with the event's.
 */
export function builtOn(
  source: Source,
  names: ReadonlySet<string>,
  workflows: readonly { from: number; to: number }[],
) {
  const declarations = children(source.top).flatMap((node) => {
    const declared =
      node.name === "ExportDeclaration"
        ? children(node).find(
            (child) => VALUE_DECLARATIONS.has(child.name) || TYPE_DECLARATIONS.has(child.name),
          )
        : node;
    return declared &&
      (VALUE_DECLARATIONS.has(declared.name) || TYPE_DECLARATIONS.has(declared.name)) &&
      !within(declared, workflows)
      ? [{ declared, names: declaredBy(source, declared) }]
      : [];
  });
  const built = new Set(names);
  for (let grown = true; grown;) {
    grown = false;
    for (const { declared, names } of declarations) {
      if (names.every((name) => built.has(name))) continue;
      const reads = findAll(
        declared,
        (node) => (readsName(node) || node.name === "TypeName") && built.has(source.of(node)),
      );
      if (reads.length === 0) continue;
      for (const name of names) built.add(name);
      grown = true;
    }
  }
  return built;
}

/**
 * The names a declaration at the top of a file gives: a type's, a function's, a class's, each
 * of a `const` (`const a = …, { b, c: d } = …`), not those of the parameters in it.
 */
function declaredBy(source: Source, declaration: SyntaxNode) {
  if (TYPE_DECLARATIONS.has(declaration.name)) {
    const definition = declaration.getChild("TypeDefinition");
    return definition ? [source.of(definition)] : [];
  }
  return children(declaration).flatMap((child) =>
    child.name === "VariableDefinition"
      ? [source.of(child)]
      : // A pattern destructured: the names it defines.
        declaration.name === "VariableDeclaration" &&
          (child.name === "ObjectPattern" || child.name === "ArrayPattern")
        ? findAll(child, (node) => node.name === "VariableDefinition").map((node) =>
            source.of(node),
          )
        : [],
  );
}

/** The type the first parameter of a function is written with: `input: Input`, `{ a }: Input`. */
function firstParameterType(run: SyntaxNode) {
  let bound = false;
  for (let node = run.getChild("ParamList")?.firstChild; node; node = node.nextSibling) {
    if (node.name === "(") continue;
    if (node.name === "," || node.name === ")") return undefined;
    if (node.name === "TypeAnnotation") return bound ? node : undefined;
    bound = true;
  }
  return undefined;
}

/**
 * Whether the type the method `run` of a class gives its input follows the event's schema
 * `old.schema`, which the engine parses that input with: none written, `unknown`, a type that
 * reads `old.schema` itself (`z.output<typeof old.schema>`), or one the file builds on it
 * (`Input`, `Context`). Not a type written by hand (`interface Input { … }`, `{ order_id:
 * string }`, `any`), nor one of another file: tsc does not tie it to the input (`@Workflow` takes
 * any schema), and a new event would leave it as it is, the run reading fields the new payload
 * has not. `defineWorkflow` types its `run` on its input itself: tsc checks it there.
 */
export function runFollows(source: Source, run: SyntaxNode | undefined, old: string) {
  const annotation = run && firstParameterType(run);
  if (!annotation) return true;
  const type = annotation.lastChild;
  if (type?.name === "TypeName" && source.of(type) === "unknown") return true;
  if (findAll(annotation, (node) => schemaOf(source, node, old)).length > 0) return true;
  const named = findAll(annotation, (node) => node.name === "TypeName").map((node) =>
    source.of(node),
  );
  if (named.length === 0) return false;
  const built = builtOn(source, typesOn(source, old).names, []);
  return named.some((name) => built.has(name));
}
