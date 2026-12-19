import type { SyntaxNode } from "@lezer/common";

import { columnDefaultOf, defaultCall, type DefaultKind } from "./column-default";
import {
  checkNewColumn,
  columnCode,
  type ColumnCode,
  isSqlName,
  NEW_DEFAULTS,
  newDefault,
  type NewColumn,
  type NewColumnType,
  TABLE_OWN_COLUMNS,
  type TableReference,
} from "./create-elements";
import { ensureImport, syncImports } from "./edit-imports";
import { rebased } from "./edit-schema";
import { indentOf, refuse, type Writer } from "./edit-writer";
import { relativeTo, SCRIPT } from "./move-imports";
import { constants, readFile } from "./read-file";
import { say } from "./say";
import { argumentsOf, children, nextCode } from "./syntax";
import {
  checkCode,
  type ColumnConstraints,
  constraintKindOf,
  constraintsRefusal,
  extrasOf,
  readChecks,
  rulesOf,
} from "./table-checks";
import type { IndexedTable } from "./types";
import { calleeOf } from "./workflow";

// The columns of a table as its form view changes them (gardening test of 2026-12-14, J3): one
// added, written as « Nouvelle table » writes it, made optional or required, or taken off; its
// constraints written as checks of the table, whether its values are unique (J23), what it
// takes by default (K9), and its type (#455). The rest
// of the file stays as written. Renaming one is left to TypeScript's own rename, which renames
// the code that reads it too: a column is a property of the table for the code.

export type TableEdit =
  /** A column added to a table of the file, by its place among them, from 0. */
  | { kind: "column-add"; table: number; column: NewColumn }
  /** Whether a row may leave it empty: `.notNull()` written or taken off. */
  | { kind: "column-optional"; at: number; optional: boolean }
  | { kind: "column-remove"; at: number }
  /**
   * The constraints of a column, all of them: those the form wrote before are replaced, a check
   * of the code stays as it is. The column by its table's place in the file and its name, not by
   * where it is: the import of `check` an edit before it adds may move it.
   */
  | {
      kind: "column-constraints";
      table: number;
      column: string;
      constraints: ColumnConstraints;
      /**
       * The constraints `constraints` was composed from, as the column said them then: only what
       * changes from them is written over what it says now. Two bounds typed in a row, the
       * second composed before the first was written (J24).
       */
      from?: ColumnConstraints;
    }
  /** Whether no two rows may hold the same value: `.unique()` written or taken off. */
  | { kind: "column-unique"; table: number; column: string; unique: boolean }
  /** What a row takes when it gives none (K9), as typed; left out, none any more. */
  | { kind: "column-default"; table: number; column: string; default?: string | boolean }
  /**
   * Its type, as « Nouvelle table » writes one: the function its chain starts from, the list of
   * its choices or the table it points at. The rest of its chain stays; its default is kept when
   * the new type takes it, and dropped otherwise.
   */
  | {
      kind: "column-type";
      table: number;
      column: string;
      type: NewColumnType;
      values?: string[];
      references?: TableReference;
    };

const PG_CORE = "drizzle-orm/pg-core";

/**
 * The tables of the file, in the order the index reads them, which numbers them: the name of each,
 * the object of its columns, either missing when it is not written as a literal.
 */
function tablesIn(writer: Writer) {
  const { source } = writer;
  return constants(source).flatMap(({ value }) => {
    if (value.name !== "CallExpression") return [];
    const callee = source.path(calleeOf(value));
    if (!callee || (callee.at(-1) !== "table" && callee.join(".") !== "pgTable")) return [];
    const [id, shape, extras] = argumentsOf(value);
    return [
      {
        name: source.string(id),
        shape: shape?.name === "ObjectExpression" ? shape : undefined,
        extras,
        call: value,
      },
    ];
  });
}

type Table = ReturnType<typeof tablesIn>[number];

/** The columns of a table: the property of each, its name, its definition. */
function columnsOf(writer: Writer, table: Table) {
  return (table.shape?.getChildren("Property") ?? []).flatMap((property) => {
    const entry = writer.source.entry(property);
    return entry?.value ? [{ property, name: entry.key, definition: entry.value }] : [];
  });
}

/** The column whose definition starts at `at`, and its table. */
function columnAt(writer: Writer, at: number) {
  for (const table of tablesIn(writer)) {
    const column = columnsOf(writer, table).find((each) => each.definition.from === at);
    if (column) return { table, ...column };
  }
  return refuse(say("table.columnMoved"));
}

/**
 * The calls of a column's chain from its end: `.notNull()`, `.default(…)`, down to the function it
 * starts from (`text()`), each with the member it calls, none for that function.
 */
function chainOf(definition: SyntaxNode) {
  const calls: { call: SyntaxNode; member?: SyntaxNode }[] = [];
  let head: SyntaxNode | null = definition;
  while (head?.name === "CallExpression") {
    const callee: SyntaxNode | null = head.firstChild;
    if (callee?.name === "MemberExpression") {
      calls.push({ call: head, member: callee });
      head = callee.firstChild;
    } else {
      calls.push({ call: head });
      head = null;
    }
  }
  return calls;
}

/** The calls of a method in a column's chain: `.notNull()`, `.primaryKey()`. */
const callsOf = (writer: Writer, definition: SyntaxNode, method: string) =>
  chainOf(definition).filter(
    ({ member }) =>
      member?.lastChild?.name === "PropertyName" && writer.source.of(member.lastChild) === method,
  );

/** Whether a column is the key of its table: `.primaryKey()` on it. */
const isKey = (writer: Writer, definition: SyntaxNode) =>
  callsOf(writer, definition, "primaryKey").length > 0;

const KEY = () => say("table.keyInCode");

function setOptional(writer: Writer, at: number, optional: boolean) {
  const { definition } = columnAt(writer, at);
  if (isKey(writer, definition)) refuse(KEY());
  const notNull = callsOf(writer, definition, "notNull");
  if (optional) {
    // Each `.notNull()` with what is between it and what it follows: a line break, a comment.
    for (const { call, member } of notNull) {
      const object = member!.firstChild!;
      writer.change(object.to, call.to, "");
    }
    return;
  }
  // At the end of its chain: wherever it is, Drizzle reads it the same.
  if (notNull.length === 0) writer.change(definition.to, definition.to, ".notNull()");
}

function removeColumn(writer: Writer, at: number) {
  const { table, property, definition } = columnAt(writer, at);
  if (isKey(writer, definition)) refuse(KEY());
  const { text } = writer;
  // With the comma after it, and the line it leaves blank.
  const after = nextCode(property);
  const end = after?.name === "," ? after.to : property.to;
  const line = writer.lineAt(property.from);
  const ownLine =
    text.slice(line.from, property.from).trim() === "" &&
    text.slice(end, writer.lineAt(end).to).trim() === "";
  let range: { from: number; to: number };
  if (ownLine) {
    const last = writer.lineAt(end);
    range = { from: line.from, to: Math.min(last.to + 1, text.length) };
  } else {
    // On one line with others: up to the next, or from the comma before it when it is the last.
    const next = after?.name === "," ? nextCode(after) : null;
    range =
      next && next.name !== "}"
        ? { from: property.from, to: next.from }
        : { from: previousComma(writer, table, property) ?? property.from, to: end };
  }
  writer.change(range.from, range.to, "");
  // Its function, its enum or the table it points at: no longer imported when nothing else reads
  // them; an enum of the file stays, which other files may read.
  syncImports(writer, [range], [], PG_CORE);
}

/** A column of the file as the index reads it: its type, what it holds. */
/** A column by its table's place in the file and its name: where it is now. */
function columnNamed(writer: Writer, place: number, name: string) {
  const table = tablesIn(writer)[place];
  const column = table && columnsOf(writer, table).find((each) => each.name === name);
  if (!table || !column) refuse(say("table.columnGone", { name }));
  return { table, ...column };
}

/** That column as the index reads it, its table with it: its type, its constraints now. */
function indexedColumn(writer: Writer, place: number, name: string) {
  const tables = readFile(writer.path, writer.text).elements.filter(
    (element): element is IndexedTable => element.kind === "table",
  );
  const table = tables[place];
  const column = table?.columns.find((each) => each.name === name);
  if (!table || !column) refuse(say("table.columnGone", { name }));
  return { table, column };
}

const OTHER_EXTRAS = () => say("table.rulesInCode");

function setConstraints(writer: Writer, edit: Extract<TableEdit, { kind: "column-constraints" }>) {
  const { table, name } = columnNamed(writer, edit.table, edit.column);
  const { table: indexed, column } = indexedColumn(writer, edit.table, edit.column);
  const constraints = edit.from
    ? rebased(edit.from, edit.constraints, column.constraints ?? {})
    : edit.constraints;
  const refused = constraintsRefusal(column, constraints);
  if (refused !== undefined) refuse(refused);
  const { source } = writer;
  const { shape, extras } = table;
  if (!shape) refuse(OTHER_EXTRAS());
  const form = extrasOf(extras, source);
  if (extras && !form) refuse(OTHER_EXTRAS());
  const parameter = form?.parameter ?? "table";
  const kind = constraintKindOf(column);
  const entries = kind
    ? rulesOf(kind, constraints).map((rule) => checkCode(rule, name, parameter))
    : [];
  // The checks the form wrote for this column, replaced; any other stays as written.
  const mine = readChecks(extras, source, indexed.columns).read.filter(
    (check) => check.column === name,
  );
  const kept = form
    ? children(form.list).filter(
        (element) => !mine.some((check) => check.call.from === element.from),
      )
    : [];
  if (!form && entries.length === 0) return;
  const indent = indentOf(writer.lineAt(table.call.from).text);
  const list = [...kept.map((element) => source.of(element)), ...entries];
  const written = `[\n${list.map((element) => `${indent}  ${element},\n`).join("")}${indent}]`;
  if (!form) {
    writer.change(shape.to, shape.to, `, (${parameter}) => ${written}`);
  } else if (list.length === 0) {
    // Nothing left in it: the argument goes, with the comma before it.
    writer.change(shape.to, extras!.to, "");
  } else {
    writer.change(form.list.from, form.list.to, written);
  }
  if (entries.length > 0) {
    syncImports(writer, [], ["check"], PG_CORE);
    ensureImport(writer, "sql", "drizzle-orm");
  } else {
    // `check` and `sql` no longer imported when nothing else reads them.
    syncImports(
      writer,
      mine.map(({ call }) => ({ from: call.from, to: call.to })),
      [],
      PG_CORE,
    );
  }
}

function setUnique(writer: Writer, place: number, name: string, unique: boolean) {
  const { definition } = columnNamed(writer, place, name);
  if (isKey(writer, definition)) refuse(KEY());
  const calls = callsOf(writer, definition, "unique");
  if (!unique) {
    for (const { call, member } of calls) writer.change(member!.firstChild!.to, call.to, "");
    return;
  }
  if (calls.length === 0) writer.change(definition.to, definition.to, ".unique()");
}

function setDefault(writer: Writer, edit: Extract<TableEdit, { kind: "column-default" }>) {
  const { definition, name } = columnNamed(writer, edit.table, edit.column);
  const { column } = indexedColumn(writer, edit.table, edit.column);
  const now = columnDefaultOf(column);
  if (!now) refuse(say("table.defaultInCode", { name }));
  const calls = ["default", "defaultNow"].flatMap((method) => callsOf(writer, definition, method));
  if (edit.default === undefined) {
    for (const { call, member } of calls) writer.change(member!.firstChild!.to, call.to, "");
    return;
  }
  const { type, values } = column;
  const written = defaultCall({ name, kind: now.kind, type, values }, edit.default);
  if ("refused" in written) refuse(written.refused);
  // In place of the one it had, on its line: the rest of the chain stays as written.
  const [last] = calls;
  if (last) writer.change(last.member!.lastChild!.from, last.call.to, written.call);
  else writer.change(definition.to, definition.to, `.${written.call}`);
}

/** Where the comma before a property is, when there is one. */
function previousComma(writer: Writer, table: Table, property: SyntaxNode) {
  let node = property.prevSibling;
  while (node && node.name !== "," && node.name !== "{") node = node.prevSibling;
  return node?.name === "," && node.from > (table.shape?.from ?? 0) ? node.from : undefined;
}

function addColumn(writer: Writer, place: number, column: NewColumn) {
  const table = tablesIn(writer)[place];
  if (!table) refuse(say("table.gone"));
  const { name: tableName, shape } = table;
  if (tableName === undefined || !shape) {
    refuse(say("table.inCode"));
  }
  const name = column.name.trim();
  if (name === "") refuse(say("table.columnNoName"));
  if (!isSqlName(name)) {
    refuse(say("create.columnName", { name }));
  }
  const columns = columnsOf(writer, table);
  if (columns.some((each) => each.name === name)) refuse(say("create.columnExists", { name }));
  const refused = checkNewColumn({ ...column, name });
  if (refused !== undefined) refuse(refused);
  const code = columnCode({ ...column, name }, tableName);
  const { source, text } = writer;
  enumFree(writer, code);

  // Before its date when it has one, as « Nouvelle table » writes them, else after the last.
  const own: readonly string[] = TABLE_OWN_COLUMNS;
  const date = columns.find((each) => each.name === own[1]);
  const multiline = source.line(shape.from) !== source.line(shape.to);
  const entry = `${name}: ${code.call}`;
  if (date) {
    const line = writer.lineAt(date.property.from);
    if (multiline && text.slice(line.from, date.property.from).trim() === "") {
      writer.change(line.from, line.from, `${indentOf(line.text)}${entry},\n`);
    } else {
      writer.change(date.property.from, date.property.from, `${entry}, `);
    }
  } else {
    const last = columns.at(-1);
    if (!last) {
      writer.change(shape.from + 1, shape.from + 1, ` ${entry} `);
    } else {
      const after = nextCode(last.property);
      const comma = after?.name === ",";
      const at = comma ? after.to : last.property.to;
      const indent = indentOf(writer.lineAt(last.property.from).text);
      writer.change(
        at,
        at,
        `${comma ? "" : ","}${multiline ? `\n${indent}` : " "}${entry}${multiline ? "," : ""}`,
      );
    }
  }

  writeAround(writer, code, []);
}

/**
 * What the code of a column needs besides its own: the list of its choices, declared after the
 * imports where « Nouvelle table » writes them; the functions of `drizzle-orm/pg-core` it calls,
 * imported, and those that the code in `replaced` called and nothing else does, no longer; the
 * table it points at, imported.
 */
function writeAround(
  writer: Writer,
  code: ColumnCode,
  replaced: readonly { from: number; to: number }[],
) {
  if (code.enum) {
    const imports = writer.source.top.getChildren("ImportDeclaration");
    const last = imports.at(-1);
    const at = last ? writer.lineAt(last.to).to : 0;
    writer.change(at, at, last ? `\n\n${code.enum.declaration}` : `${code.enum.declaration}\n\n`);
  }
  syncImports(writer, replaced, code.pg, PG_CORE);
  if (code.references) {
    const folder = writer.path.slice(0, Math.max(0, writer.path.lastIndexOf("/")));
    ensureImport(
      writer,
      code.references.declaredAs,
      relativeTo(folder, code.references.path.replace(SCRIPT, "")),
    );
  }
}

/** The code of a column whose list of choices it declares: none when the file has it already. */
function enumFree(writer: Writer, code: ColumnCode) {
  if (code.enum && constants(writer.source).some((each) => each.name === code.enum!.variable)) {
    refuse(say("table.enumExists", { name: code.enum.variable }));
  }
}

/** Defaults of these kinds mean the same thing: a number, a time. */
const familyOf = (kind: DefaultKind) =>
  kind === "int" || kind === "decimal" || kind === "number"
    ? "number"
    : kind === "day" || kind === "moment"
      ? "time"
      : kind;

function setType(writer: Writer, edit: Extract<TableEdit, { kind: "column-type" }>) {
  const { table, definition, name } = columnNamed(writer, edit.table, edit.column);
  const { column } = indexedColumn(writer, edit.table, edit.column);
  if (isKey(writer, definition)) refuse(KEY());
  if (table.name === undefined) refuse(say("table.inCode"));
  const wanted: NewColumn = {
    name,
    type: edit.type,
    optional: true,
    ...(edit.values ? { values: edit.values } : {}),
    ...(edit.references ? { references: edit.references } : {}),
  };
  const refused = checkNewColumn(wanted);
  if (refused !== undefined) refuse(refused);
  const code = columnCode(wanted, table.name);
  enumFree(writer, code);
  const chain = chainOf(definition);
  const start = chain.at(-1)!.call;
  // What its chain starts from, without what columnCode writes after it for a relation.
  const reference = code.references ? `.references(() => ${code.references.declaredAs}.id)` : "";
  const call = code.call.slice(0, code.call.length - reference.length);
  const replaced = [{ from: start.from, to: start.to }];
  writer.change(start.from, start.to, call);

  // Its default, when the new type means the same by it: a day's « now » for a moment, 3 for 3.0;
  // not `false` made a text.
  const now = columnDefaultOf(column);
  const next = NEW_DEFAULTS[edit.type];
  const kept =
    now?.value === undefined || next === undefined || familyOf(now.kind) !== familyOf(next)
      ? undefined
      : newDefault(wanted, now.kind === "boolean" ? now.value === "true" : now.value);
  const defaults = ["default", "defaultNow"].flatMap((method) =>
    callsOf(writer, definition, method),
  );
  const written = kept && "call" in kept ? kept.call : undefined;
  const dropped = [...defaults, ...callsOf(writer, definition, "references")];
  if (written !== undefined) {
    // In place of the first, on its line.
    const [{ call: first, member }] = dropped.splice(0, 1) as [(typeof dropped)[number]];
    writer.change(member!.lastChild!.from, first.to, written);
  }
  for (const { call: each, member } of dropped) {
    const range = { from: member!.firstChild!.to, to: each.to };
    replaced.push(range);
    writer.change(range.from, range.to, "");
  }
  if (reference) writer.change(definition.to, definition.to, reference);
  writeAround(writer, code, replaced);
}

/** Makes an edit of the columns of a table, or refuses it, in French. */
export function editTable(writer: Writer, edit: TableEdit) {
  switch (edit.kind) {
    case "column-add":
      addColumn(writer, edit.table, edit.column);
      break;
    case "column-optional":
      setOptional(writer, edit.at, edit.optional);
      break;
    case "column-remove":
      removeColumn(writer, edit.at);
      break;
    case "column-constraints":
      setConstraints(writer, edit);
      break;
    case "column-unique":
      setUnique(writer, edit.table, edit.column, edit.unique);
      break;
    case "column-default":
      setDefault(writer, edit);
      break;
    case "column-type":
      setType(writer, edit);
      break;
  }
}
