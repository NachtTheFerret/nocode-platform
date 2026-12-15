import type { SyntaxNode } from "@lezer/common";

import {
  connectiveOf,
  DB_OPERATORS,
  type DbSyntax,
  dbSyntaxOf,
  DRIZZLE_MODULE,
  isAggregate,
  likeEscaped,
  NO_VALUE,
  tableCall,
} from "./database";
import type { DatabaseEdit, DbConditionInput, ValueEdit } from "./edit";
import {
  dropUnusedImports,
  ensureImport,
  LINE_WIDTH,
  swapImport,
  syncImports,
} from "./edit-imports";
import { setProperty, writeFailure } from "./edit-options";
import { type Values, valuesAt } from "./edit-pass";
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

/** Makes an edit of a database step. */
export function editDatabase(writer: Writer, edit: DatabaseEdit) {
  switch (edit.kind) {
    case "where":
      setCondition(writer, edit);
      break;
    case "connective":
      setConnective(writer, edit);
      break;
    case "no-row":
      setNoRow(writer, edit);
      break;
    case "table":
      setTable(writer, edit);
      break;
    case "kept":
      setKept(writer, edit);
      break;
    case "limit":
      setLimit(writer, edit);
      break;
    case "summed":
      setSummed(writer, edit);
      break;
  }
}

const KEPT_BY_A_READ =
  "Les champs gardés sont ceux d'une lecture, ou d'une écriture qui rend ses lignes (returning).";
const LIMIT_OF_A_LIST = "Un nombre de lignes est celui d'une lecture de lignes.";
const SUMMED_BY_A_TOTAL = "Une colonne additionnée est celle d'un total.";

/** The column a total adds up, inside its `select`: `sum(ordersTable.quantity)`. */
function setSummed(writer: Writer, edit: Extract<DatabaseEdit, { kind: "summed" }>) {
  const { syntax } = databaseStep(writer, edit.at, edit.undo, SUMMED_BY_A_TOTAL);
  if (syntax.operation !== "sum") refuse(SUMMED_BY_A_TOTAL);
  const { column } = edit;
  if (!IDENTIFIER.test(column)) refuse(`« ${column} » n'est pas le nom d'une colonne.`);
  // The reader read it so (aggregateOf): `{ total: sum(t.c).mapWith(Number) }`.
  const select = syntax.calls.get("select") as SyntaxNode;
  const property = argumentsOf(select)[0]?.getChild("Property");
  const value = property ? writer.source.entry(property)?.value : undefined;
  const summed = value ? calleeOf(value)?.firstChild : undefined;
  const name = summed ? argumentsOf(summed)[0]?.lastChild : undefined;
  if (name?.name !== "PropertyName") refuse(SUMMED_BY_A_TOTAL);
  writer.change(name.from, name.to, column);
}

/**
 * How many rows a read of rows gives at most: `limit(20)`, changed where it is or added at the end
 * of its chain; taken off for all of them.
 */
function setLimit(writer: Writer, edit: Extract<DatabaseEdit, { kind: "limit" }>) {
  const { syntax } = databaseStep(writer, edit.at, edit.undo, LIMIT_OF_A_LIST);
  if (syntax.operation !== "list") refuse(LIMIT_OF_A_LIST);
  const { limit } = edit;
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) {
    refuse("Le nombre de lignes est un entier, 1 au moins.");
  }
  const call = syntax.calls.get("limit");
  if (limit === undefined) {
    if (!call) return;
    // `limit` goes, from the end of the call before it: its line with it, in a chain.
    const before = calleeOf(call)?.firstChild as SyntaxNode;
    writer.change(before.to, call.to, "");
    return;
  }
  if (call) {
    const list = call.getChild("ArgList") as SyntaxNode;
    writer.change(list.from, list.to, `(${limit})`);
  } else {
    writer.change(syntax.query.to, syntax.query.to, `.limit(${limit})`);
  }
}

/**
 * The columns a read keeps, in its `select`: `select({ id: ordersTable.id })`, each under its own
 * name, or `select()` for all of them. On one line when it fits there, a column a line else, as
 * the formatter writes them.
 */
function setKept(writer: Writer, edit: Extract<DatabaseEdit, { kind: "kept" }>) {
  const { database, syntax } = databaseStep(writer, edit.at, edit.undo, KEPT_BY_A_READ);
  const read = syntax.operation === "read" || syntax.operation === "list";
  const write = ["insert", "update", "delete"].includes(syntax.operation);
  // A read keeps them in its `select`, a write gives them back in its `returning` (ADR 0019).
  const list = syntax.calls.get(read ? "select" : "returning")?.getChild("ArgList");
  if ((!read && !write) || !list) refuse(KEPT_BY_A_READ);
  let written = "";
  if (edit.columns) {
    const columns = [...new Set(edit.columns)];
    if (columns.length === 0) {
      refuse(
        read ? "Une lecture garde au moins un champ." : "Une écriture rend au moins un champ.",
      );
    }
    for (const column of columns) {
      if (!IDENTIFIER.test(column)) refuse(`« ${column} » n'est pas le nom d'une colonne.`);
    }
    const table = database.table.local;
    const properties = columns.map((column) => `${column}: ${table}.${column}`);
    const single = `{ ${properties.join(", ")} }`;
    const line = writer.lineAt(list.from);
    const indent = indentOf(line.text);
    const width = line.text.length - (list.to - list.from - 2) + single.length;
    written =
      width <= LINE_WIDTH
        ? single
        : `{\n${properties.map((property) => `${indent}${writer.unit}${property},`).join("\n")}\n${indent}}`;
  }
  writer.change(list.from + 1, list.to - 1, written);
}

/**
 * The table of a query changed where the query reads it, and only there: the code after it reads
 * what comes back, whatever its table. The columns the query reads (`ordersTable.id`) and writes
 * (the keys of its values) are checked against those of the new table when they are given.
 */
function setTable(writer: Writer, edit: Extract<DatabaseEdit, { kind: "table" }>) {
  const { database, syntax } = databaseStep(
    writer,
    edit.at,
    edit.undo,
    "Une table est celle d'une étape en base.",
  );
  const { local, from } = edit.table;
  if (!IDENTIFIER.test(local)) refuse(`« ${local} » n'est pas le nom d'une table.`);
  const old = database.table.local;
  if (local === old) return;
  const { source } = writer;
  const reads = findAll(syntax.query, (node) => readsName(node) && source.of(node) === old);
  if (edit.columns) {
    const used = new Set<string>();
    for (const read of reads) {
      const member = read.parent;
      const column = member?.lastChild;
      // Lezer gives a new node at each visit: the old table is the object by its place.
      if (member?.name === "MemberExpression" && member.from === read.from) {
        if (column?.name === "PropertyName") used.add(source.of(column));
      }
    }
    if (database.values && "fields" in database.values) {
      for (const field of database.values.fields) used.add(field.name);
    }
    const missing = [...used].find((column) => !edit.columns?.includes(column));
    if (missing !== undefined) {
      refuse(
        `La table ${edit.name ?? local} n'a pas la colonne ${missing} : retirez-la d'abord de l'étape.`,
      );
    }
  }
  for (const read of reads) writer.change(read.from, read.to, local);
  swapImport(writer, old, local, from, reads);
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
    // The query is in the step's method: what run has where it calls the step can be passed.
    values: valuesAt(writer, node.database.at.from, undo ? undefined : at),
  };
}

/**
 * `eq(ordersTable.id, orderId)`, checked: a column by its name, a comparison, a value. « Contient »
 * looks for its text between `%`, its own `%` and `_` escaped (`ilike(t.name, "%50\\%%")`), or for
 * a name or an expression between them in a template, as it is. « Est vide » and « n'est pas
 * vide » have no value.
 */
function conditionCode(condition: DbConditionInput, table: string, values: Values) {
  const { column, operator, value } = condition;
  if (!IDENTIFIER.test(column)) refuse(`« ${column} » n'est pas le nom d'une colonne.`);
  if (!DB_OPERATORS.has(operator)) refuse(`${operator} n'est pas une comparaison de l'éditeur.`);
  const compared = `${table}.${column}`;
  if (NO_VALUE.has(operator)) {
    if (value !== undefined) refuse("« Est vide » et « n'est pas vide » n'ont pas de valeur.");
    return `${operator}(${compared})`;
  }
  if (value === undefined) refuse(`La condition sur ${column} attend sa valeur.`);
  const what = `La valeur de ${column}`;
  if (operator === "ilike") {
    if ("fixed" in value) {
      if (typeof value.fixed !== "string") {
        refuse("« Contient » cherche un texte : écrivez-le, ou donnez un nom qui en tient un.");
      }
      return `ilike(${compared}, ${quoted(`%${likeEscaped(value.fixed)}%`)})`;
    }
    return `ilike(${compared}, \`%\${${values.code(value, what)}}%\`)`;
  }
  if (operator === "inArray" && "fixed" in value) {
    refuse(
      '« Est dans » cherche parmi une liste : ["paid", "shipped"], ou un nom qui en tient une.',
    );
  }
  return `${operator}(${compared}, ${values.code(value, what)})`;
}

const LAST_OF_AN_UPDATE =
  "Une mise à jour garde au moins une condition : sans elle, elle changerait toutes les lignes de sa table.";
const LAST_OF_A_DELETE =
  "Une suppression garde au moins une condition : sans elle, elle supprimerait toutes les lignes de sa table.";
const NOT_THERE = "Cette étape n'a pas cette condition.";

/** Takes `nodes[index]` out of the arguments it is among, with the comma that joins it. */
function removeArgument(writer: Writer, nodes: readonly SyntaxNode[], index: number) {
  const node = nodes[index] as SyntaxNode;
  const next = nodes[index + 1];
  const previous = nodes[index - 1];
  if (next) writer.change(node.from, next.from, "");
  else if (previous) writer.change(previous.to, node.to, "");
}

/**
 * The conditions of the `where` of a read or an update, as written: one alone is the argument of
 * `where`, several those of the `and(…)` or `or(…)` it is (`top`), and a group those of an
 * `and(…)` or `or(…)` among them. Refused when the reader gave them as code.
 */
function whereOf(writer: Writer, edit: { at: number; undo?: boolean | undefined }) {
  const step = databaseStep(
    writer,
    edit.at,
    edit.undo,
    "Une condition est celle d'une lecture, d'une mise à jour ou d'une suppression.",
  );
  const { database, syntax } = step;
  if (syntax.operation === "insert") refuse("Une insertion n'a pas de condition.");
  const { where } = database;
  if (!where || "code" in where) {
    refuse("Ces conditions ne sont pas écrites une par une : modifiez-les dans la vue Code.");
  }
  const call = syntax.calls.get("where");
  const given = call ? argumentsOf(call)[0] : undefined;
  const top =
    given && connectiveOf(given, writer.source, importsOf(writer.source)) ? given : undefined;
  const items = top ? argumentsOf(top) : given ? [given] : [];
  return { ...step, where, call, given, top, items };
}

/**
 * A condition of the `where` of a read or an update, or of one of its groups. A new one is added
 * after the last; a first one alone is the argument of `where`, a second makes `and(…)` of both.
 * A group goes with its last condition; the `and(…)` or `or(…)` of the `where` with its
 * next-to-last. The names of Drizzle the change writes are imported; those it takes out go when
 * nothing else reads them.
 */
function setCondition(writer: Writer, edit: Extract<DatabaseEdit, { kind: "where" }>) {
  const { syntax, values, where, call, given, top, items } = whereOf(writer, edit);
  const { source } = writer;
  const table = source.of(syntax.table);
  const count = where.conditions.length;
  const { index, group, condition } = edit;
  const valid = (place: number, of: number, adding: boolean) =>
    Number.isInteger(place) && place >= 0 && (place < of || (place === of && adding));

  /** A new condition or group after the others, the first of the `where` or the second. */
  const add = (code: string, needed: string[]) => {
    if (!given) {
      // The first: after the call before `where` in the chain (`from(…)`, `set(…)`, `delete(…)`).
      const before = syntax.calls.get(
        syntax.operation === "update" ? "set" : tableCall(syntax.operation),
      ) as SyntaxNode;
      writer.change(before.to, before.to, `.where(${code})`);
      syncImports(writer, [], needed, DRIZZLE_MODULE);
    } else if (!top) {
      writer.change(given.from, given.to, `${where.connective}(${source.of(given)}, ${code})`);
      syncImports(writer, [], [...needed, where.connective], DRIZZLE_MODULE);
    } else {
      const last = items.at(-1) as SyntaxNode;
      writer.change(last.to, last.to, `, ${code}`);
      syncImports(writer, [], needed, DRIZZLE_MODULE);
    }
  };

  /** The condition or group at `at` among those of the `where`, taken off. */
  const remove = (at: number) => {
    const node = items[at];
    if (!node || !given || !call) return refuse(NOT_THERE);
    if (count === 1) {
      if (syntax.operation === "update") refuse(LAST_OF_AN_UPDATE);
      if (syntax.operation === "delete") refuse(LAST_OF_A_DELETE);
      // `where` goes, from the end of the call before it: its line with it, in a chain.
      const before = calleeOf(call)?.firstChild as SyntaxNode;
      writer.change(before.to, call.to, "");
      syncImports(writer, [given], [], DRIZZLE_MODULE);
    } else if (count === 2) {
      // `and(a, b)` without `a` is `b`.
      const other = items[1 - at] as SyntaxNode;
      writer.change(given.from, given.to, source.of(other));
      syncImports(writer, [node, calleeOf(given) as SyntaxNode], [], DRIZZLE_MODULE);
    } else {
      removeArgument(writer, items, at);
      syncImports(writer, [node], [], DRIZZLE_MODULE);
    }
  };

  if (group === undefined) {
    if (!valid(index, count, condition !== undefined)) refuse(NOT_THERE);
    if (!condition) return remove(index);
    const code = conditionCode(condition, table, values);
    const node = items[index];
    if (!node) return add(code, [condition.operator]);
    if ("connective" in (where.conditions[index] as object)) {
      refuse("Les conditions d'un groupe se changent une par une.");
    }
    writer.change(node.from, node.to, code);
    syncImports(writer, [node], [condition.operator], DRIZZLE_MODULE);
    return;
  }

  if (group === count) {
    // A new group, with its first condition: the other way from those around it.
    if (!condition || index !== 0) refuse(NOT_THERE);
    if (count === 0) refuse("Un groupe se met parmi d'autres conditions : ajoutez-en une d'abord.");
    const connective = where.connective === "and" ? "or" : "and";
    const code = `${connective}(${conditionCode(condition, table, values)})`;
    return add(code, [condition.operator, connective]);
  }

  const held = valid(group, count, false) ? where.conditions[group] : undefined;
  const node = items[group];
  if (!held || !("connective" in held) || !node) return refuse("Cette étape n'a pas ce groupe.");
  const nodes = argumentsOf(node);
  const size = held.conditions.length;
  if (!valid(index, size, condition !== undefined)) refuse(NOT_THERE);
  if (!condition) {
    if (size === 1) return remove(group);
    removeArgument(writer, nodes, index);
    syncImports(writer, [nodes[index] as SyntaxNode], [], DRIZZLE_MODULE);
    return;
  }
  const code = conditionCode(condition, table, values);
  const old = nodes[index];
  if (old) writer.change(old.from, old.to, code);
  else writer.change((nodes.at(-1) as SyntaxNode).to, (nodes.at(-1) as SyntaxNode).to, `, ${code}`);
  syncImports(writer, old ? [old] : [], [condition.operator], DRIZZLE_MODULE);
}

/** How the conditions of the `where`, or of one of its groups, hold together: `and`, `or`. */
function setConnective(writer: Writer, edit: Extract<DatabaseEdit, { kind: "connective" }>) {
  const { where, top, items } = whereOf(writer, edit);
  const { group, connective } = edit;
  if (connective !== "and" && connective !== "or") {
    refuse(`${String(connective)} ne lie pas des conditions : ce sont « et » ou « ou ».`);
  }
  let node: SyntaxNode | undefined;
  if (group === undefined) {
    node = top;
    if (!node) refuse("Une condition seule n'est liée à rien : ajoutez-en une autre.");
  } else {
    const held = where.conditions[group];
    node = held && "connective" in held ? items[group] : undefined;
    if (!node) refuse("Cette étape n'a pas ce groupe.");
  }
  const callee = calleeOf(node) as SyntaxNode;
  if (writer.source.of(callee) === connective) return;
  writer.change(callee.from, callee.to, connective);
  syncImports(writer, [callee], [connective], DRIZZLE_MODULE);
}

/** A column an insert or an update writes: `.values({ … })`, `.set({ … })`. */
export function setColumn(writer: Writer, edit: Extract<ValueEdit, { kind: "field" }>) {
  const { syntax, values } = databaseStep(
    writer,
    edit.at,
    edit.undo,
    "Des colonnes à écrire sont celles d'une insertion ou d'une mise à jour.",
  );
  if (syntax.operation === "read" || syntax.operation === "list") {
    refuse("Une lecture n'écrit pas de colonne.");
  }
  if (syntax.operation === "delete") refuse("Une suppression n'écrit pas de colonne.");
  if (isAggregate(syntax.operation)) refuse("Un compte ou un total n'écrit pas de colonne.");
  const call = syntax.calls.get(syntax.operation === "insert" ? "values" : "set") as SyntaxNode;
  const object = argumentsOf(call)[0];
  if (!object || !fieldsOf(object, writer.source)) {
    refuse("Ces valeurs ne sont pas écrites colonne par colonne : modifiez-les dans la vue Code.");
  }
  const { name } = edit;
  if (!IDENTIFIER.test(name)) refuse(`« ${name} » n'est pas le nom d'une colonne.`);
  const code = edit.value === undefined ? undefined : values.code(edit.value, `La colonne ${name}`);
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
    "Un échec faute de ligne est celui d'une lecture, d'une mise à jour ou d'une suppression.",
  );
  if (syntax.operation === "insert") {
    refuse("Une insertion rend toujours sa ligne : elle n'échoue pas faute de ligne.");
  }
  if (isAggregate(syntax.operation)) {
    refuse("Un compte ou un total rend toujours un nombre : il n'échoue pas faute de ligne.");
  }
  const { fail } = edit;
  const { guard, binding, statement } = syntax;
  if (!fail) {
    if (!guard) return;
    const lines = linesOf(writer, guard);
    if (!lines)
      refuse("Cet échec partage ses lignes avec d'autre code : retirez-le dans la vue Code.");
    removeLines(writer, lines.from, lines.to);
    // The rows of a write nothing else reads: `const rows = await …` is `await …` again.
    const value = statement.getChild("AwaitExpression");
    if ((syntax.operation === "update" || syntax.operation === "delete") && binding && value) {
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
