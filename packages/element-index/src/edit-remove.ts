import type { SyntaxNode } from "@lezer/common";

import { dropUnusedImports } from "./edit-imports";
import { declaredBy } from "./edit-names";
import {
  linesOf,
  readsName,
  refuse,
  removeLines,
  statementOf,
  within,
  type Writer,
} from "./edit-writer";
import type { WorkflowIn } from "./read-file";
import { findAll, returnedValue } from "./syntax";
import { calleeOf, thisMember, walkOutline } from "./workflow";

// Removing a part: its statement with its comments, the methods of the steps nothing calls any
// more with what undoes them, and the names nothing reads any more from the imports.

export function removePart(writer: Writer, at: number, undo: boolean | undefined) {
  if (undo) {
    writer.part(at, true);
    refuse("Cette étape en défait une autre : retirez-la dans la vue Code.");
  }
  const { node, workflow } = writer.part(at);
  if (node.kind === "code") refuse("Un bloc de code se modifie dans la vue Code.");
  const statement = statementOf(writer, at, node);
  // A name it declares that the code still reads: the code would not compile.
  if (statement.name === "VariableDeclaration") {
    const scope = statement.parent;
    for (const name of declaredBy(writer, statement)) {
      const read = scope
        ? findAll(
            scope,
            (child) =>
              child.from > statement.to && readsName(child) && writer.source.of(child) === name,
          )
        : [];
      if (read.length > 0) refuse(`${name} sert plus loin : retirez d'abord ce qui s'en sert.`);
    }
  }
  // A return whose value is a part (`return waitFor(…)`): the part stays, awaited.
  if (statement.name === "ReturnStatement") {
    const value = returnedValue(statement);
    if (value && holdsParts(value, workflow)) {
      const awaitedAlready = value.name === "AwaitExpression";
      writer.change(
        statement.from,
        statement.to,
        `${awaitedAlready ? "" : "await "}${writer.source.of(value)};`,
      );
      return;
    }
  }
  const lines = linesOf(writer, statement);
  const removed = lines ?? { from: statement.from, to: statement.to };
  if (lines) removeLines(writer, lines.from, lines.to);
  else writer.change(statement.from, statement.to, "");
  const ranges = [removed];
  // The methods of the steps it called that nothing else calls now, and what undoes them.
  if (workflow.body) {
    const { methods, steps } = workflow.klass;
    const pending = stepsCalledIn(writer, statement, methods);
    const gone = new Set<string>();
    while (pending.length > 0) {
      const name = pending.pop() as string;
      if (gone.has(name) || name === "run") continue;
      const method = methods.get(name);
      if (!method || referencedOutside(writer, workflow, name, ranges)) continue;
      gone.add(name);
      // With its comments: the generator writes one above each method that undoes.
      const methodLines = linesOf(writer, method) ?? {
        from: writer.lineAt(method.from).from,
        to: writer.lineAt(method.to).to,
      };
      ranges.push(methodLines);
      removeLines(writer, methodLines.from, methodLines.to);
      pending.push(...stepsCalledIn(writer, method, methods));
      const undoName = writer.source.string(steps.get(name)?.settings.get("undo"));
      if (undoName) pending.push(undoName);
    }
  }
  dropUnusedImports(writer, ranges);
}

/** Whether a piece of code holds parts of the outline: a step, a wait. */
function holdsParts(code: SyntaxNode, workflow: WorkflowIn) {
  let holds = false;
  walkOutline(workflow.indexed.outline, (node) => {
    if (node.kind !== "return" && node.at.from >= code.from && node.at.to <= code.to) {
      holds = true;
    }
  });
  return holds;
}

/** The methods of the class a piece of code calls on `this`. */
function stepsCalledIn(writer: Writer, code: SyntaxNode, methods: Map<string, SyntaxNode>) {
  return findAll(code, (node) => node.name === "CallExpression").flatMap((call) => {
    const name = thisMember(calleeOf(call), writer.source);
    return name !== undefined && methods.has(name) ? [name] : [];
  });
}

/**
 * What names a method of the class of a workflow: each `this.name` (a call, or the method passed
 * on), and each `undo: "name"` in the `@Step` of a step, the only undo the engine reads.
 */
export function referencesTo(writer: Writer, workflow: WorkflowIn, name: string) {
  const { source } = writer;
  const members = workflow.body
    ? findAll(
        workflow.body,
        (node) => node.name === "MemberExpression" && thisMember(node, source) === name,
      )
    : [];
  const undos = [...workflow.klass.steps.values()].flatMap((step) => {
    const value = step.settings.get("undo");
    return value && source.string(value) === name ? [value] : [];
  });
  return { members, undos };
}

/** Whether a method is still called or named as an undo, out of the ranges that go. */
function referencedOutside(
  writer: Writer,
  workflow: WorkflowIn,
  name: string,
  ranges: { from: number; to: number }[],
) {
  const { members, undos } = referencesTo(writer, workflow, name);
  return [...members, ...undos].some((node) => !within(node, ranges));
}
