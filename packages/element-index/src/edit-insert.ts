import type { SyntaxNode } from "@lezer/common";

import type { Imported, NewPart, PartPlace } from "./edit";
import { ensureImport, importsFor, LINE_WIDTH, syncImports } from "./edit-imports";
import { checkMethodName, checkSiblings, checkVariable, prefixAt } from "./edit-names";
import {
  checkDuration,
  checkExpression,
  checkKey,
  checkMethod,
  checkStatus,
  codeStatement,
  IDENTIFIER,
  indentOf,
  linesOf,
  quoted,
  refuse,
  restIsBlank,
  statementOf,
  type Writer,
} from "./edit-writer";
import type { WorkflowIn } from "./read-file";
import { argumentsOf, children, ifBranches, importedBy } from "./syntax";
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
  // A call goes through the field of its function, which the class may have already.
  const lines = (workflow: WorkflowIn) => statementLines(part, workflow);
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
    insertAfter(writer, statement, lines(workflow));
  } else if ("last" in place || place.first === "run") {
    // `run` itself: that of the first workflow of the file.
    workflow = writer.workflows[0] ?? refuse("Ce fichier ne déclare aucun workflow.");
    const run = runFor(writer, workflow, part);
    const block = writer.bodyOf(run);
    checkPart(writer, workflow, part, { scope: block, run, at: block.from + 1 });
    const outer = indentOf(writer.lineAt(run.from).text);
    if ("last" in place) insertLast(writer, block, outer, lines(workflow));
    else insertFirst(writer, block, outer, lines(workflow));
  } else {
    const found = writer.part(place.first);
    workflow = found.workflow;
    const run = runFor(writer, workflow, part);
    const target = blockFor(writer, place.first, place.branch, found.node);
    const at = target.block ? target.block.from + 1 : target.after;
    checkPart(writer, workflow, part, { scope: target.scope, run, at });
    if (target.block) insertFirst(writer, target.block, target.outer, lines(workflow));
    else addClause(writer, target.clause, target.after, target.outer, lines(workflow));
  }
  const imports = importsFor(part);
  if (part.kind === "step" && workflow.body) {
    const field = isDatabaseStep(part) ? databaseField(writer, workflow, imports) : undefined;
    addStepMethod(writer, workflow, part, field);
  }
  if (part.kind === "call" && fieldOf(workflow, part.function) === undefined) {
    inject(writer, workflow, `private readonly ${part.field}: ${part.function.local}`);
  }
  // The names of one module in one change: two changes of the same braces would overlap. In the
  // order of their modules: new lines at one place are written in the order they are made.
  const byModule = new Map<string, string[]>();
  for (const [name, module] of imports) {
    byModule.set(module, [...(byModule.get(module) ?? []), name]);
  }
  for (const [module, names] of [...byModule].toSorted(([a], [b]) => a.localeCompare(b))) {
    if (names.length === 1) ensureImport(writer, names[0] as string, module);
    else syncImports(writer, [], names, module);
  }
}

type DatabaseStep = Extract<NewPart, { table: Imported }>;

const isDatabaseStep = (part: NewPart): part is DatabaseStep =>
  part.kind === "step" && "table" in part;

/** Whether a new step keeps what it gives under its name: a row, rows, or a number. */
const keepsWhatItGives = (part: NewPart) =>
  part.kind === "step" &&
  (part.does === "read" || part.does === "list" || part.does === "count" || part.does === "sum");

/** Where the workflows of an application take the database, as the generator imports it. */
const WORKFLOWS_MODULE = "#src/workflows/workflows.module";
/** What the database is typed with, and where from. */
const DATABASE_TYPE = "Db";
const DATABASE_MODULE = "@repo/db";

/**
 * The field of the class typed `Db` that a database step queries: the one it has, or `db`,
 * injected by its constructor as the generator writes it, in a constructor added before `run` or
 * as a parameter of its own. What that needs imported goes into `imports`.
 */
function databaseField(writer: Writer, workflow: WorkflowIn, imports: [string, string][]) {
  const { klass } = workflow;
  for (const [name, type] of klass.fields) if (type.local === DATABASE_TYPE) return name;
  const name = "db";
  if (klass.fields.has(name) || klass.methods.has(name)) {
    refuse("La classe a déjà un champ db : ajoutez l'étape dans la vue Code.");
  }
  inject(writer, workflow, `@Inject(WORKFLOW_DB) private readonly ${name}: ${DATABASE_TYPE}`);
  imports.push(["Inject", "@nestjs/common"], ["WORKFLOW_DB", WORKFLOWS_MODULE]);
  // A type only: the file may import it already, unused until now.
  const typed = writer.source.top
    .getChildren("ImportDeclaration")
    .some((declaration) =>
      importedBy(declaration).some((node) => writer.source.of(node) === DATABASE_TYPE),
    );
  if (!typed) imports.push([`type ${DATABASE_TYPE}`, DATABASE_MODULE]);
  return name;
}

/**
 * A parameter of the constructor of a workflow's class, which Nest injects: one more after those
 * it has, or a constructor added before `run`.
 */
function inject(writer: Writer, workflow: WorkflowIn, parameter: string) {
  const body = writer.classOf(workflow);
  const constructor = body.getChildren("MethodDeclaration").find((method) => {
    const named = method.getChild("PropertyDefinition");
    return named !== null && writer.source.of(named) === "constructor";
  });
  const list = constructor?.getChild("ParamList");
  if (list) {
    const last = children(list).at(-1);
    const at = last ? last.to : list.from + 1;
    writer.change(at, at, last ? `, ${parameter}` : parameter);
  } else {
    const run = writer.runOf(workflow);
    const line = writer.lineAt(run.from);
    writer.change(line.from, line.from, `${indentOf(line.text)}constructor(${parameter}) {}\n\n`);
  }
}

/** The field of the class that holds `type`, injected by its constructor; none if none does. */
function fieldOf(workflow: WorkflowIn, type: Imported) {
  for (const [name, held] of workflow.klass.fields) if (held.local === type.local) return name;
  return undefined;
}

/** The `run` a new part goes in; a step written as a method goes only in a class. */
function runFor(writer: Writer, workflow: WorkflowIn, part: NewPart) {
  if (part.kind === "step" && !workflow.body) {
    refuse("Une étape en méthode s'ajoute à un workflow écrit en classe, pas à defineWorkflow.");
  }
  if (part.kind === "call" && !workflow.body) {
    refuse("Une fonction s'appelle depuis un workflow écrit en classe, pas depuis defineWorkflow.");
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
  // A workflow HTTP runs in the request (conception, section 4): the reader refuses a pause there
  // (`wait-in-http`), so the writer does not add one.
  if ((part.kind === "sleep" || part.kind === "wait") && workflow.indexed.trigger.type === "http") {
    refuse(
      part.kind === "sleep"
        ? "Un workflow HTTP s'exécute dans la requête : il ne fait pas de pause. Faites-la dans un workflow déclenché par un événement."
        : "Un workflow HTTP s'exécute dans la requête : il n'attend pas d'événement. Attendez-le dans un workflow déclenché par un événement.",
    );
  }
  switch (part.kind) {
    case "step":
      if (workflow.body) checkMethodName(writer, workflow, part.name);
      siblings(part.name);
      if (part.does === "http") checkMethod(part.method);
      if (isDatabaseStep(part)) {
        if (!IDENTIFIER.test(part.table.local)) {
          refuse(`« ${part.table.local} » n'est pas le nom d'une table.`);
        }
        // What a read gives is kept under its name, for the steps after it.
        if (keepsWhatItGives(part)) checkVariable(writer, part.name, scope, run, imported);
        if (part.does === "delete") {
          if (part.key === undefined) {
            refuse("Une suppression commence par une condition sur une colonne de sa table.");
          }
          if (!IDENTIFIER.test(part.key)) refuse(`« ${part.key} » n'est pas le nom d'une colonne.`);
        }
        if (part.does === "sum") {
          if (part.column === "") refuse("Un total additionne une colonne de sa table.");
          if (!IDENTIFIER.test(part.column)) {
            refuse(`« ${part.column} » n'est pas le nom d'une colonne.`);
          }
        }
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
    case "call":
      if (!IDENTIFIER.test(part.function.local) || !IDENTIFIER.test(part.method)) {
        refuse(`« ${part.function.local}.${part.method} » n'est pas une étape de fonction.`);
      }
      // A new field of the class: a name no member has.
      if (fieldOf(workflow, part.function) === undefined) {
        checkMethodName(writer, workflow, part.field);
      }
      break;
    default:
      break;
  }
}

/** The lines of the statement a new part is, without their indentation. */
function statementLines(part: NewPart, workflow: WorkflowIn): string[] {
  switch (part.kind) {
    case "call":
      return [`await this.${fieldOf(workflow, part.function) ?? part.field}.${part.method}();`];
    case "step":
      return keepsWhatItGives(part)
        ? [`const ${part.name} = await this.${part.name}();`]
        : [`await this.${part.name}();`];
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
      const statement = writer.syntaxAt(at, "ForStatement", "WhileStatement", "DoStatement");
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
  /** The field typed `Db` a database step queries. */
  field: string | undefined,
) {
  const { unit } = writer;
  const after =
    [...workflow.klass.steps.values()].at(-1)?.node ??
    workflow.klass.methods.get("run") ??
    refuse("Ce workflow n'a pas de méthode run.");
  const member = indentOf(writer.lineAt(after.from).text);
  const inner = member + unit;
  const body = (...statements: string[]) => [
    `async ${part.name}() {`,
    ...statements.map((statement) => `${unit}${statement}`),
    "}",
  ];
  const db = `this.${field}`;
  let lines: string[];
  switch (part.does) {
    case "http":
      lines = body(
        `return httpRequest({ method: ${quoted(part.method)}, url: ${quoted(part.url)} });`,
      );
      break;
    // The first row, or null: the journal keeps what a step gives, and keeps no undefined.
    case "read":
      lines = body(
        `const [row] = await ${db}.select().from(${part.table.local}).limit(1);`,
        "return row ?? null;",
      );
      break;
    // A hundred rows at most: the journal keeps what a step gives, and its drawer says so.
    case "list":
      lines = body(
        `const rows = await ${db}.select().from(${part.table.local}).limit(100);`,
        "return rows;",
      );
      break;
    // A number, 0 when no row is there: a total of no row is null in SQL, and the steps after it
    // compare a number. Drizzle gives a total as a text, `mapWith(Number)` makes it one.
    case "count":
    case "sum": {
      const table = part.table.local;
      const [key, asked] =
        part.does === "count"
          ? ["count", "count()"]
          : ["total", `sum(${table}.${part.column}).mapWith(Number)`];
      const single = `const [row] = await ${db}.select({ ${key}: ${asked} }).from(${table});`;
      const query =
        inner.length + single.length <= LINE_WIDTH
          ? [single]
          : [
              `const [row] = await ${db}`,
              `${unit}.select({ ${key}: ${asked} })`,
              `${unit}.from(${table});`,
            ];
      lines = body(...query, `return row?.${key} ?? 0;`);
      break;
    }
    case "insert":
      lines = body(`await ${db}.insert(${part.table.local}).values({});`);
      break;
    // A condition that holds no row, as an update starts with nothing to set: the step deletes no
    // row before its drawer changes the condition, and a delete keeps one (edit-database.ts).
    case "delete":
      lines = body(
        `await ${db}.delete(${part.table.local}).where(inArray(${part.table.local}.${part.key ?? "id"}, []));`,
      );
      break;
    // No condition yet: its drawer says so. Drizzle refuses to set nothing, so it changes no row
    // before a column is given.
    case "update":
      lines = body(`await ${db}.update(${part.table.local}).set({});`);
      break;
    default:
      lines = [`async ${part.name}() {}`];
  }
  // A write in its step's transaction, as the generator writes it: its checkpoint and its write
  // land together, and a crash between them does not write it twice. The editor left it out, and
  // its own check then warned of the code it had just written (test of 2026-12-13).
  const decorator =
    part.does === "insert" || part.does === "update" || part.does === "delete"
      ? "@Step({ transactional: true })"
      : "@Step()";
  const written = [decorator, ...lines]
    .map((line) => `\n${line.startsWith(unit) ? inner + line.slice(unit.length) : member + line}`)
    .join("");
  const end = writer.lineAt(after.to).to;
  writer.change(end, end, `\n${written}`);
}
