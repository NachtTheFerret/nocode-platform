import type { SyntaxNode } from "@lezer/common";

import { type DbSyntax, dbSyntaxOf, DRIZZLE_MODULE } from "./database";
import type { DatabaseEdit, DbConditionInput, ValueEdit } from "./edit";
import { dropUnusedImports, ensureImport, syncImports } from "./edit-imports";
import { setProperty, writeFailure } from "./edit-options";
import { codeOf } from "./edit-values";
import {
  checkStatus,
  IDENTIFIER,
  indentOf,
  linesOf,
  quoted,
  refuse,
  removeLines,
  type Writer,
} from "./edit-writer";
import { importsOf } from "./read-file";
import { scopeAt } from "./scope";
import { argumentsOf, findAll, readsName } from "./syntax";
import { fieldsOf } from "./values";
import { calleeOf, ENGINE_MODULE } from "./workflow";

// The steps that read or write the database, in the forms the reader knows (database.ts): the
// conditions of their `where`, the columns they write, and what they do when no row comes back.
// Each change is made where the code has it; the operators of Drizzle a `where` uses are
// imported, and those it no longer uses taken out.

const OPERATORS = new Set<string>(["eq", "ne", "gt", "gte", "lt", "lte"]);

/** Makes an edit of a database step. */
export function editDatabase(writer: Writer, edit: DatabaseEdit) {
  switch (edit.kind) {
    case "where":
      setCondition(writer, edit);
      break;
    case "no-row":
      setNoRow(writer, edit);
      break;
  }
}

/** The database step at `at`: what the reader read of it, its syntax, the names its query reads. */
function databaseStep(writer: Writer, at: number, undo: boolean | undefined, refusal: string) {
  const { node, workflow } = writer.partOfKind(at, undo, "step", refusal);
  if (!node.database || !node.method) refuse(refusal);
  const method = writer.stepAt(workflow, node.method);
  const syntax = dbSyntaxOf(method.body, writer.source, workflow.klass, importsOf(writer.source));
  if (!syntax) refuse("Cette étape n'est plus une opération en base : son code a changé depuis.");
  return {
    database: node.database,
    syntax,
    body: method.body as SyntaxNode,
    names: scopeAt(writer.source, node.database.at.from),
  };
}

/** `eq(ordersTable.id, orderId)`, checked: a column by its name, a comparison, a value. */
function conditionCode(
  condition: DbConditionInput,
  table: string,
  names: Parameters<typeof codeOf>[1],
) {
  const { column, operator, value } = condition;
  if (!IDENTIFIER.test(column)) refuse(`« ${column} » n'est pas le nom d'une colonne.`);
  if (!OPERATORS.has(operator)) refuse(`${operator} n'est pas une comparaison de l'éditeur.`);
  return `${operator}(${table}.${column}, ${codeOf(value, names, `La valeur de ${column}`)})`;
}

/**
 * A condition of the `where` of a read or an update: one alone is the argument of `where`,
 * several are those of `and(…)`. The names of Drizzle the change writes are imported; those it
 * takes out go when nothing else reads them.
 */
function setCondition(writer: Writer, edit: Extract<DatabaseEdit, { kind: "where" }>) {
  const { database, syntax, names } = databaseStep(
    writer,
    edit.at,
    edit.undo,
    "Une condition est celle d'une lecture ou d'une mise à jour.",
  );
  const { source } = writer;
  if (syntax.operation === "insert") refuse("Une insertion n'a pas de condition.");
  const { where } = database;
  if (!where || "code" in where) {
    refuse("Ces conditions ne sont pas écrites une par une : modifiez-les dans la vue Code.");
  }
  const count = where.conditions.length;
  const { index, condition } = edit;
  if (!Number.isInteger(index) || index < 0 || index > count || (index === count && !condition)) {
    refuse("Cette étape n'a pas cette condition.");
  }
  const table = source.of(syntax.table);
  const call = syntax.calls.get("where");
  const given = call ? argumentsOf(call)[0] : undefined;
  const and = given ? calleeOf(given) : undefined;
  const inAnd = and !== undefined && and !== null && source.of(and) === "and";
  const nodes = given ? (inAnd ? argumentsOf(given) : [given]) : [];
  const node = nodes[index];

  if (condition) {
    const code = conditionCode(condition, table, names);
    if (node) {
      writer.change(node.from, node.to, code);
      syncImports(writer, [node], [condition.operator], DRIZZLE_MODULE);
    } else if (!given) {
      // The first: after the call before `where` in the chain (`from(…)`, `set(…)`).
      const before = syntax.calls.get(syntax.operation === "read" ? "from" : "set") as SyntaxNode;
      writer.change(before.to, before.to, `.where(${code})`);
      syncImports(writer, [], [condition.operator], DRIZZLE_MODULE);
    } else if (!inAnd) {
      writer.change(given.from, given.to, `and(${source.of(given)}, ${code})`);
      syncImports(writer, [], [condition.operator, "and"], DRIZZLE_MODULE);
    } else {
      const last = nodes.at(-1) as SyntaxNode;
      writer.change(last.to, last.to, `, ${code}`);
      syncImports(writer, [], [condition.operator], DRIZZLE_MODULE);
    }
    return;
  }

  if (!node || !given || !call) return refuse("Cette étape n'a pas cette condition.");
  if (count === 1) {
    if (syntax.operation === "update") {
      refuse(
        "Une mise à jour garde au moins une condition : sans elle, elle changerait toutes les lignes de sa table.",
      );
    }
    // `where` goes, from the end of the call before it: its line with it, in a chain.
    const before = calleeOf(call)?.firstChild as SyntaxNode;
    writer.change(before.to, call.to, "");
    syncImports(writer, [given], [], DRIZZLE_MODULE);
  } else if (count === 2) {
    // `and(a, b)` without `a` is `b`.
    const other = nodes[1 - index] as SyntaxNode;
    writer.change(given.from, given.to, source.of(other));
    syncImports(writer, [node, and as SyntaxNode], [], DRIZZLE_MODULE);
  } else {
    const next = nodes[index + 1];
    const previous = nodes[index - 1];
    if (next) writer.change(node.from, next.from, "");
    else if (previous) writer.change(previous.to, node.to, "");
    syncImports(writer, [node], [], DRIZZLE_MODULE);
  }
}

/** A column an insert or an update writes: `.values({ … })`, `.set({ … })`. */
export function setColumn(writer: Writer, edit: Extract<ValueEdit, { kind: "field" }>) {
  const { syntax, names } = databaseStep(
    writer,
    edit.at,
    edit.undo,
    "Des colonnes à écrire sont celles d'une insertion ou d'une mise à jour.",
  );
  if (syntax.operation === "read") refuse("Une lecture n'écrit pas de colonne.");
  const call = syntax.calls.get(syntax.operation === "insert" ? "values" : "set") as SyntaxNode;
  const object = argumentsOf(call)[0];
  if (!object || !fieldsOf(object, writer.source)) {
    refuse("Ces valeurs ne sont pas écrites colonne par colonne : modifiez-les dans la vue Code.");
  }
  const { name } = edit;
  if (!IDENTIFIER.test(name)) refuse(`« ${name} » n'est pas le nom d'une colonne.`);
  const code =
    edit.value === undefined ? undefined : codeOf(edit.value, names, `La colonne ${name}`);
  setProperty(
    writer,
    object,
    name,
    code,
    () => {
      if (syntax.operation === "update") refuse("Une mise à jour change au moins une colonne.");
      // An insert of none: each column takes its default.
      writer.change(object.from, object.to, "{}");
    },
    { fields: true },
  );
}

/** Whether the body reads a name other than in `but` (where it is bound, or the check that goes). */
function reads(
  writer: Writer,
  body: SyntaxNode,
  name: string,
  but: readonly { from: number; to: number }[],
) {
  return findAll(body, readsName).some(
    (node) =>
      writer.source.of(node) === name &&
      !but.some((range) => node.from >= range.from && node.to <= range.to),
  );
}

/** A name the method has nowhere for the rows an update gives: `rows`, or another. */
function freeName(writer: Writer, syntax: DbSyntax, body: SyntaxNode) {
  const taken = new Set(scopeAt(writer.source, syntax.statement.from).map((known) => known.name));
  for (const node of findAll(body, (node) => node.name === "VariableDefinition")) {
    taken.add(writer.source.of(node));
  }
  const free = ["rows", "updated", "changed"].find((candidate) => !taken.has(candidate));
  if (free) return free;
  let count = 2;
  while (taken.has(`rows${count}`)) count += 1;
  return `rows${count}`;
}

/**
 * What a read or an update does when no row comes back: `if (!row) { throw new WorkflowError(…) }`
 * after its query, written as the generator writes it. An update that gives nothing back is made
 * to give its rows first; taken off, they go again when nothing else reads them.
 */
function setNoRow(writer: Writer, edit: Extract<DatabaseEdit, { kind: "no-row" }>) {
  const { database, syntax, body } = databaseStep(
    writer,
    edit.at,
    edit.undo,
    "Un échec faute de ligne est celui d'une lecture ou d'une mise à jour.",
  );
  if (syntax.operation === "insert") {
    refuse("Une insertion rend toujours sa ligne : elle n'échoue pas faute de ligne.");
  }
  const { fail } = edit;
  const { guard, binding, statement } = syntax;
  if (!fail) {
    if (!guard) return;
    const lines = linesOf(writer, guard);
    if (!lines)
      refuse("Cet échec partage ses lignes avec d'autre code : retirez-le dans la vue Code.");
    removeLines(writer, lines.from, lines.to);
    // The rows of an update nothing else reads: `const rows = await …` is `await …` again.
    const value = statement.getChild("AwaitExpression");
    if (syntax.operation === "update" && binding && value) {
      if (!reads(writer, body, binding.name, [guard, { from: statement.from, to: value.from }])) {
        writer.change(statement.from, value.from, "");
      }
    }
    dropUnusedImports(writer, [guard]);
    return;
  }
  if (fail.status !== undefined) checkStatus(fail.status);
  if (guard) {
    if (fail.status === undefined && fail.message === undefined) {
      refuse("Donnez à cet échec un code, un message ou les deux.");
    }
    if (!syntax.thrown || database.noRow === undefined) {
      refuse("Cet échec n'est pas écrit tel quel : modifiez-le dans la vue Code.");
    }
    writeFailure(writer, syntax.thrown, fail.status, fail.message);
    return;
  }
  if (fail.status === undefined) refuse("Un échec faute de ligne a un code : un statut HTTP.");
  const rows = binding ?? { name: freeName(writer, syntax, body), first: false };
  if (!binding) {
    writer.change(statement.from, statement.from, `const ${rows.name} = `);
    if (!syntax.calls.has("returning")) {
      writer.change(syntax.query.to, syntax.query.to, ".returning()");
    }
  }
  const indent = indentOf(writer.lineAt(statement.from).text);
  const test = rows.first ? `!${rows.name}` : `${rows.name}.length === 0`;
  const thrown = `throw new WorkflowError(${[
    String(fail.status),
    ...(fail.message === undefined ? [] : [quoted(fail.message)]),
  ].join(", ")});`;
  writer.change(
    statement.to,
    statement.to,
    `\n${indent}if (${test}) {\n${indent}${writer.unit}${thrown}\n${indent}}`,
  );
  ensureImport(writer, "WorkflowError", ENGINE_MODULE);
}
