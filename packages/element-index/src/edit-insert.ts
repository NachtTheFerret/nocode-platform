import type { SyntaxNode } from "@lezer/common";

import type { NewPart, PartPlace } from "./edit";
import { ensureImport, importsFor } from "./edit-imports";
import { checkMethodName, checkSiblings, checkVariable, prefixAt } from "./edit-names";
import {
  checkDuration,
  checkExpression,
  checkKey,
  checkStatus,
  codeStatement,
  indentOf,
  linesOf,
  quoted,
  refuse,
  restIsBlank,
  statementOf,
  type Writer,
} from "./edit-writer";
import type { WorkflowIn } from "./read-file";
import { argumentsOf, children, ifBranches } from "./syntax";
import type { OutlineNode } from "./types";
import { functionParts } from "./workflow";

// Adding a part: its statement, written at the indentation of where it goes, the method of a new
// step, and what it imports.

/** The branches each part that holds others has: none for a group or a loop, whose block is one. */
const BRANCHES: Partial<Record<OutlineNode["kind"], readonly string[]>> = {
  group: [],
  for: [],
  try: ["try", "catch", "finally"],
  if: ["then", "else"],
};

export function insertPart(writer: Writer, place: PartPlace, part: NewPart) {
  let workflow: WorkflowIn;
  const lines = statementLines(part);
  if ("after" in place) {
    if (place.undo) {
      writer.part(place.after, true);
      refuse(
        "Rien ne s'ajoute après une étape qui en défait une autre : ajoutez la partie dans la vue Code.",
      );
    }
    const found = writer.part(place.after);
    workflow = found.workflow;
    const run = runFor(writer, workflow, part);
    const statement = anchorOf(writer, place.after, found.node);
    checkPart(writer, workflow, part, {
      scope: statement.parent ?? statement,
      run,
      at: statement.to,
    });
    insertAfter(writer, statement, lines);
  } else if ("last" in place || place.first === "run") {
    // `run` itself: that of the first workflow of the file.
    workflow = writer.workflows[0] ?? refuse("Ce fichier ne déclare aucun workflow.");
    const run = runFor(writer, workflow, part);
    const block = writer.bodyOf(run);
    checkPart(writer, workflow, part, { scope: block, run, at: block.from + 1 });
    const outer = indentOf(writer.lineAt(run.from).text);
    if ("last" in place) insertLast(writer, block, outer, lines);
    else insertFirst(writer, block, outer, lines);
  } else {
    const found = writer.part(place.first);
    workflow = found.workflow;
    const run = runFor(writer, workflow, part);
    const target = blockFor(writer, place.first, place.branch, found.node);
    const at = target.block ? target.block.from + 1 : target.after;
    checkPart(writer, workflow, part, { scope: target.scope, run, at });
    if (target.block) insertFirst(writer, target.block, target.outer, lines);
    else addClause(writer, target.clause, target.after, target.outer, lines);
  }
  if (part.kind === "step" && workflow.body) addStepMethod(writer, workflow, part);
  for (const [name, module] of importsFor(part)) ensureImport(writer, name, module);
}

/** The `run` a new part goes in; a step written as a method goes only in a class. */
function runFor(writer: Writer, workflow: WorkflowIn, part: NewPart) {
  if (part.kind === "step" && !workflow.body) {
    refuse("Une étape en méthode s'ajoute à un workflow écrit en classe, pas à defineWorkflow.");
  }
  return writer.runOf(workflow);
}

/**
 * What a new part must be to be written: names free where they go (`scope`, a block or the
 * statement a clause is added to, in `run`), a key no other part of its block of keys has (that
 * of `at`, where it is written), code that reads as one expression, settings the engine takes.
 */
function checkPart(
  writer: Writer,
  workflow: WorkflowIn,
  part: NewPart,
  where: { scope: SyntaxNode; run: SyntaxNode; at: number },
) {
  const { scope, run, at } = where;
  const imported = importsFor(part).map(([name]) => name);
  const siblings = (key: string) => checkSiblings(workflow, key, [prefixAt(workflow, at)]);
  switch (part.kind) {
    case "step":
      if (workflow.body) checkMethodName(writer, workflow, part.name);
      siblings(part.name);
      if (part.does === "http" && !/^[A-Z]+$/.test(part.method)) {
        refuse("Une méthode HTTP s'écrit en capitales : GET, POST…");
      }
      break;
    case "sleep":
      checkKey(part.key);
      siblings(part.key);
      checkDuration(part.duration, "Une durée");
      break;
    case "group":
      checkKey(part.key);
      siblings(part.key);
      break;
    case "wait":
      checkVariable(writer, part.key, scope, run, imported);
      siblings(part.key);
      if (part.timeout !== undefined) checkDuration(part.timeout, "Un délai");
      break;
    case "for":
      checkVariable(writer, part.item, scope, run, imported);
      checkExpression(part.over, "La liste");
      break;
    case "if":
      checkExpression(part.condition, "La condition");
      break;
    case "fail":
      checkStatus(part.status);
      break;
    default:
      break;
  }
}

/** The lines of the statement a new part is, without their indentation. */
function statementLines(part: NewPart): string[] {
  switch (part.kind) {
    case "step":
      return [`await this.${part.name}();`];
    case "sleep":
      return [`await sleep(${quoted(part.duration)}, { key: ${quoted(part.key)} });`];
    case "wait": {
      const options = [
        `key: ${quoted(part.key)}`,
        ...(part.timeout ? [`timeout: ${quoted(part.timeout)}`] : []),
      ];
      return [`const ${part.key} = await waitFor(${part.event.local}, { ${options.join(", ")} });`];
    }
    case "emit":
      return [`await emit(${part.event.local}, {});`];
    case "fail":
      return [`throw new WorkflowError(${part.status}, ${quoted(part.message)});`];
    case "group":
      return [`await group(${quoted(part.key)}, async () => {});`];
    case "if":
      return [`if (${part.condition}) {`, "}"];
    case "try":
      return ["try {", "} catch {", "}"];
    case "for":
      return [`for (const ${part.item} of ${part.over}) {`, "}"];
  }
}

/** What ends its block: nothing after it runs. */
const ENDS = ["ReturnStatement", "ThrowStatement", "ContinueStatement", "BreakStatement"];

/**
 * The statement a new part goes after: refused after one that ends its block (a return, a
 * failure), and after a block of code that ends with one, or with a `continue` or a `break`.
 */
function anchorOf(writer: Writer, at: number, node: OutlineNode): SyntaxNode {
  const ends =
    "Rien ne s'exécute après un return, un échec, un break ou un continue : ajoutez la partie avant.";
  if (node.kind === "return" || node.kind === "fail") refuse(ends);
  if (node.kind !== "code") return statementOf(writer, at, node);
  const first = codeStatement(writer, node.at.from);
  const last =
    children(first.parent ?? first)
      .filter((statement) => statement.from >= first.from && statement.to <= node.at.to)
      .at(-1) ?? first;
  if (ENDS.includes(last.name)) refuse(ends);
  return last;
}

/**
 * Lines after a statement, at its indentation: on the next line, or right after it when its
 * line goes on with other code (a block that closes on the same line).
 */
function insertAfter(writer: Writer, statement: SyntaxNode, lines: string[]) {
  const indent = indentOf(writer.lineAt(statement.from).text);
  const written = lines.map((line) => `\n${indent}${line}`).join("");
  const at = restIsBlank(writer, statement.to) ? writer.lineAt(statement.to).to : statement.to;
  writer.change(at, at, written);
}

/** Lines last in the block of `run`, before the return or the failure it ends with. */
function insertLast(writer: Writer, block: SyntaxNode, outer: string, lines: string[]) {
  const last = children(block).at(-1);
  if (!last) {
    insertFirst(writer, block, outer, lines);
    return;
  }
  if (last.name !== "ReturnStatement" && last.name !== "ThrowStatement") {
    insertAfter(writer, last, lines);
    return;
  }
  const own = linesOf(writer, last);
  if (own) {
    const indent = indentOf(writer.lineAt(last.from).text);
    writer.change(own.from, own.from, lines.map((line) => `${indent}${line}\n`).join(""));
    return;
  }
  const indent = outer + writer.unit;
  writer.change(last.from, last.from, lines.map((line) => `${line}\n${indent}`).join(""));
}

/**
 * The block of the part at `at` a new part goes first in, made if missing (a `catch`, a
 * `finally`, an `else`); `scope`, where its names are seen from. A branch the part does not
 * have is refused.
 */
function blockFor(
  writer: Writer,
  at: number,
  branch: string | undefined,
  node: OutlineNode,
):
  | { block: SyntaxNode; outer: string; scope: SyntaxNode }
  | {
      block?: undefined;
      clause: "catch" | "finally" | "else";
      after: number;
      outer: string;
      scope: SyntaxNode;
    } {
  const branches = BRANCHES[node.kind];
  if (!branches) refuse("Cette partie ne contient pas d'autres parties.");
  if (branch !== undefined && !branches.includes(branch)) {
    refuse(`Cette partie n'a pas de branche ${branch}.`);
  }
  switch (node.kind) {
    case "group": {
      const call = writer.syntaxAt(at, "CallExpression");
      const body = functionParts(argumentsOf(call)[1], writer.source)?.body;
      if (body?.name !== "Block") {
        refuse("La fonction de ce groupe est une expression : modifiez-la dans le code.");
      }
      return { block: body, outer: indentOf(writer.lineAt(call.from).text), scope: body };
    }
    case "for": {
      const statement = writer.syntaxAt(at, "ForStatement");
      const block = statement.getChild("Block") ?? refuse("Cette boucle n'a pas de bloc.");
      return { block, outer: indentOf(writer.lineAt(statement.from).text), scope: block };
    }
    case "try": {
      const statement = writer.syntaxAt(at, "TryStatement");
      const outer = indentOf(writer.lineAt(statement.from).text);
      const tried = statement.getChild("Block") ?? refuse("Cet Essayer n'a pas de bloc.");
      const caught = statement.getChild("CatchClause");
      const always = statement.getChild("FinallyClause");
      if (branch === "catch") {
        const block = caught?.getChild("Block");
        return block
          ? { block, outer, scope: block }
          : { clause: "catch", after: tried.to, outer, scope: statement };
      }
      if (branch === "finally") {
        const block = always?.getChild("Block");
        return block
          ? { block, outer, scope: block }
          : { clause: "finally", after: (caught ?? tried).to, outer, scope: statement };
      }
      return { block: tried, outer, scope: tried };
    }
    case "if": {
      const statement = writer.syntaxAt(at, "IfStatement");
      const outer = indentOf(writer.lineAt(statement.from).text);
      const { thenBranch: then, elseBranch: otherwise } = ifBranches(statement);
      if (!then) refuse("Ce Si n'a pas de bloc : modifiez-le dans le code.");
      if (branch === "else") {
        if (!otherwise) return { clause: "else", after: then.to, outer, scope: statement };
        if (otherwise.name !== "Block") {
          refuse("Son Sinon est un autre Si : ajoutez la partie dans celui-là.");
        }
        return { block: otherwise, outer, scope: otherwise };
      }
      if (then.name !== "Block") refuse("Ce Si n'a pas de bloc : modifiez-le dans le code.");
      return { block: then, outer, scope: then };
    }
    default:
      return refuse("Cette partie ne contient pas d'autres parties.");
  }
}

/**
 * Lines first in a block, one level in from the line the block opens on; under the `//` comment
 * that line ends with, which stays where it is.
 */
function insertFirst(writer: Writer, block: SyntaxNode, outer: string, lines: string[]) {
  const indent = outer + writer.unit;
  const written = lines.map((line) => `\n${indent}${line}`).join("");
  const opening = writer.lineAt(block.from);
  const remark =
    restIsBlank(writer, block.from + 1) &&
    writer.text.slice(block.from + 1, opening.to).trim() !== "";
  const empty = writer.text.slice(block.from + 1, block.to - 1).trim() === "";
  if (remark) writer.change(opening.to, opening.to, written);
  else if (empty) writer.change(block.from + 1, block.to - 1, `${written}\n${outer}`);
  else writer.change(block.from + 1, block.from + 1, written);
}

/** A `catch`, `finally` or `else` the statement lacks, with the lines in it. */
function addClause(
  writer: Writer,
  clause: "catch" | "finally" | "else",
  after: number,
  outer: string,
  lines: string[],
) {
  const indent = outer + writer.unit;
  const inner = lines.map((line) => `\n${indent}${line}`).join("");
  writer.change(after, after, ` ${clause} {${inner}\n${outer}}`);
}

/** The method of a new step: after the last step of the class, or after `run`. */
function addStepMethod(
  writer: Writer,
  workflow: WorkflowIn,
  part: Extract<NewPart, { kind: "step" }>,
) {
  const { unit } = writer;
  const after =
    [...workflow.klass.steps.values()].at(-1)?.node ??
    workflow.klass.methods.get("run") ??
    refuse("Ce workflow n'a pas de méthode run.");
  const member = indentOf(writer.lineAt(after.from).text);
  const inner = member + unit;
  const lines =
    part.does === "http"
      ? [
          `async ${part.name}() {`,
          `${unit}return httpRequest({ method: ${quoted(part.method)}, url: ${quoted(part.url)} });`,
          "}",
        ]
      : [`async ${part.name}() {}`];
  const written = ["@Step()", ...lines]
    .map((line) => `\n${line.startsWith(unit) ? inner + line.slice(unit.length) : member + line}`)
    .join("");
  const end = writer.lineAt(after.to).to;
  writer.change(end, end, `\n${written}`);
}
