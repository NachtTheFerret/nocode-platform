import type { SyntaxNode } from "@lezer/common";

import {
  checkNewColumn,
  columnCode,
  isSqlName,
  type NewColumn,
  TABLE_OWN_COLUMNS,
} from "./create-elements";
import { ensureImport, syncImports } from "./edit-imports";
import { indentOf, refuse, type Writer } from "./edit-writer";
import { relativeTo, SCRIPT } from "./move-imports";
import { constants } from "./read-file";
import { argumentsOf, nextCode } from "./syntax";
import { calleeOf } from "./workflow";

// The columns of a table as its form view changes them (gardening test of 2026-12-14, J3): one
// added, written as « Nouvelle table » writes it, made optional or required, or taken off. The
// rest of the file stays as written. Renaming one is left to TypeScript's own rename, which
// renames the code that reads it too: a column is a property of the table for the code.

export type TableEdit =
  /** A column added to a table of the file, by its place among them, from 0. */
  | { kind: "column-add"; table: number; column: NewColumn }
  /** Whether a row may leave it empty: `.notNull()` written or taken off. */
  | { kind: "column-optional"; at: number; optional: boolean }
  | { kind: "column-remove"; at: number };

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
    const [id, shape] = argumentsOf(value);
    return [
      {
        name: source.string(id),
        shape: shape?.name === "ObjectExpression" ? shape : undefined,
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
  return refuse("Cette colonne n'est plus où l'index la lisait : relisez le fichier.");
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

const KEY = "La clé de la table se change dans la vue Code.";

function setOptional(writer: Writer, at: number, optional: boolean) {
  const { definition } = columnAt(writer, at);
  if (isKey(writer, definition)) refuse(KEY);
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
  if (isKey(writer, definition)) refuse(KEY);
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

/** Where the comma before a property is, when there is one. */
function previousComma(writer: Writer, table: Table, property: SyntaxNode) {
  let node = property.prevSibling;
  while (node && node.name !== "," && node.name !== "{") node = node.prevSibling;
  return node?.name === "," && node.from > (table.shape?.from ?? 0) ? node.from : undefined;
}

function addColumn(writer: Writer, place: number, column: NewColumn) {
  const table = tablesIn(writer)[place];
  if (!table) refuse("Cette table n'est plus dans le fichier : relisez-le.");
  const { name: tableName, shape } = table;
  if (tableName === undefined || !shape) {
    refuse(
      "Cette table ne s'écrit pas comme le formulaire l'écrit : ajoutez la colonne dans la vue Code.",
    );
  }
  const name = column.name.trim();
  if (!isSqlName(name)) {
    refuse(
      `Le nom de la colonne ${name || "(vide)"} s'écrit en minuscules, chiffres et _, sans chiffre au début.`,
    );
  }
  const columns = columnsOf(writer, table);
  if (columns.some((each) => each.name === name)) refuse(`La table a déjà sa colonne ${name}.`);
  const refused = checkNewColumn({ ...column, name });
  if (refused !== undefined) refuse(refused);
  const code = columnCode({ ...column, name }, tableName);
  const { source, text } = writer;
  if (code.enum && constants(source).some((constant) => constant.name === code.enum!.variable)) {
    refuse(`Le fichier déclare déjà ${code.enum.variable}.`);
  }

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

  if (code.enum) {
    // After the imports, where « Nouvelle table » writes its lists.
    const imports = source.top.getChildren("ImportDeclaration");
    const last = imports.at(-1);
    const at = last ? writer.lineAt(last.to).to : 0;
    writer.change(at, at, last ? `\n\n${code.enum.declaration}` : `${code.enum.declaration}\n\n`);
  }
  syncImports(writer, [], code.pg, PG_CORE);
  if (column.type === "relation" && column.references) {
    const folder = writer.path.slice(0, Math.max(0, writer.path.lastIndexOf("/")));
    ensureImport(
      writer,
      column.references.declaredAs,
      relativeTo(folder, column.references.path.replace(SCRIPT, "")),
    );
  }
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
  }
}
