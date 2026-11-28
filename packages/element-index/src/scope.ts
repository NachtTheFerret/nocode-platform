import type { SyntaxNode } from "@lezer/common";

import { awaited, children, findAll, initializerOf, Source } from "./syntax";
import type { ScopeName } from "./types";
import { calleeOf, pathOf } from "./workflow";

// The names a value can refer to at a place of a workflow (V3-valeur, « Référence »): what its
// function takes, and what the code declares before that place in the blocks around it. A step
// written as a method sees its own parameters, not what `run` declares.

/**
 * The names the code may read at `offset` of a workflow's file: what the function there takes,
 * and what the blocks around it declare before it, in the order of the text.
 */
export function namesAt(text: string, offset: number): ScopeName[] {
  return scopeAt(new Source(text), offset);
}

/** Where a part may read the names of: the blocks, loops and functions around it. */
export function scopeAt(source: Source, offset: number): ScopeName[] {
  const found: (ScopeName & { from: number })[] = [];
  const seen = new Set<string>();
  const add: Add = (name, origin, from, type) => {
    // An inner name hides an outer one of the same name.
    if (seen.has(name)) return;
    seen.add(name);
    found.push(type ? { name, origin, type, from } : { name, origin, from });
  };
  // In the order of the text: the input first, then what each part declares.
  const ordered = () =>
    found.toSorted((a, b) => a.from - b.from).map(({ from: _from, ...name }) => name);
  for (let node: SyntaxNode | null = source.top.resolveInner(offset, 1); node; node = node.parent) {
    switch (node.name) {
      case "Block":
        declaredBefore(node, offset, source, add);
        break;
      case "ForStatement": {
        const spec = node.getChild("ForOfSpec") ?? node.getChild("ForInSpec");
        const body = node.lastChild;
        if (spec && body && offset >= body.from) {
          for (const definition of bindings(spec)) {
            add(source.of(definition), "loop", definition.from);
          }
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
      case "FunctionExpression": {
        const run = isRunProperty(node, source);
        parameters(node, source, add, run);
        // `run` of `defineWorkflow`: nothing outside it is the workflow's.
        if (run) return ordered();
        break;
      }
      case "MethodDeclaration":
        // A method sees its own parameters, then the class: nothing of `run`.
        parameters(
          node,
          source,
          add,
          source.of(node.getChild("PropertyDefinition") ?? node) === "run",
        );
        return ordered();
    }
  }
  return ordered();
}

type Add = (name: string, origin: ScopeName["origin"], from: number, type?: string) => void;

/** `run: async (input) => …` in `defineWorkflow({ … })`. */
function isRunProperty(fn: SyntaxNode, source: Source) {
  const property = fn.parent;
  if (property?.name !== "Property") return false;
  return source.entry(property)?.key === "run";
}

/** The parameters of a function: the first of `run` is its input. */
function parameters(fn: SyntaxNode, source: Source, add: Add, run: boolean) {
  const list = fn.getChild("ParamList");
  if (!list) return;
  children(list).forEach((parameter, index) => {
    const origin = run && index === 0 ? "input" : "parameter";
    if (parameter.name === "VariableDefinition") {
      const annotation =
        parameter.nextSibling?.name === "TypeAnnotation" ? parameter.nextSibling : null;
      add(
        source.of(parameter),
        origin,
        parameter.from,
        annotation ? source.of(annotation).replace(/^:\s*/, "") : undefined,
      );
      return;
    }
    for (const definition of bindings(parameter))
      add(source.of(definition), origin, definition.from);
  });
}

/** The names a declaration or a pattern binds: `[x, { y }]` binds x and y. */
function bindings(node: SyntaxNode) {
  if (node.name === "VariableDefinition") return [node];
  if (node.name === "ObjectPattern" || node.name === "ArrayPattern") {
    return findAll(node, (candidate) => candidate.name === "VariableDefinition");
  }
  return children(node).flatMap((child) =>
    child.name === "VariableDefinition"
      ? [child]
      : child.name === "ObjectPattern" || child.name === "ArrayPattern"
        ? findAll(child, (candidate) => candidate.name === "VariableDefinition")
        : [],
  );
}

/** What the statements of a block before `offset` declare, with what they hold. */
function declaredBefore(block: SyntaxNode, offset: number, source: Source, add: Add) {
  const before = children(block).filter((statement) => statement.to <= offset);
  // The last declaration first: it hides an earlier one of the same name.
  for (const statement of before.toReversed()) {
    if (statement.name !== "VariableDeclaration") continue;
    const origin = originOf(initializerOf(statement), source);
    const annotation = statement.getChild("TypeAnnotation");
    for (const definition of bindings(statement)) {
      add(
        source.of(definition),
        origin,
        definition.from,
        annotation && statement.getChild("VariableDefinition")?.from === definition.from
          ? source.of(annotation).replace(/^:\s*/, "")
          : undefined,
      );
    }
  }
}

/** What a declaration holds: the result of a step, an event waited for, or any value. */
function originOf(value: SyntaxNode | null, source: Source): ScopeName["origin"] {
  const call = awaited(value);
  if (call?.name !== "CallExpression") return "variable";
  const callee = pathOf(calleeOf(call), source);
  if (callee?.[0] === "this" || callee?.[0] === "step") return "step";
  if (callee?.[0] === "waitFor") return "wait";
  return "variable";
}
