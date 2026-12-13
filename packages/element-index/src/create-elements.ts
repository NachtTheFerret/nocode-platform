import { type Creation, isSlug, type WrittenFile } from "./create-workflow";
import { syncImports } from "./edit-imports";
import { addToModule, aliasOf, APP_SOURCE, append, edited, moduleIn, pascal } from "./edit-module";
import { indentOf, quoted, Refusal, refuse, type Writer } from "./edit-writer";
import { importsOf } from "./read-file";
import { argumentsOf, children } from "./syntax";
import { calleeOf } from "./workflow";

// A new event, function or table, written where the project's conventions want them (board
// V3-nouvel-element, lot 8 of the big test; ADR 0020, revision of 22 November): an event or a
// function in the folder of its kind, `events/` or `functions/`, of the folder chosen; an event
// declared to the engine by its module (`WorkflowsModule.forFeature({ events })`), a function in
// its providers. A function is a class of steps (ADR 0023): it starts with one, empty, as a new
// workflow does. A table goes where the generator writes them, exported for drizzle-kit.

const WORKFLOWS = "#src/workflows/workflows.module";
const ENGINE = "@repo/workflow";

/** The types a field of a new event's payload takes, each with the zod that writes it. */
export const NEW_FIELD_TYPES = {
  string: "z.string()",
  int: "z.int()",
  number: "z.number()",
  boolean: "z.boolean()",
  uuid: "z.uuid()",
  datetime: "z.iso.datetime()",
} as const;
export type NewFieldType = keyof typeof NEW_FIELD_TYPES;

export interface NewEvent {
  /** The folder chosen: the file goes in its `events/`. */
  folder: string;
  /** Its name, as workflows wait for it: `order.shipped`. */
  name: string;
  /** What the console shows of it, written when given: « Commande expédiée ». */
  description?: string;
  fields: { name: string; type: NewFieldType }[];
}

export interface NewFunction {
  /** The folder chosen: the file goes in its `functions/`. */
  folder: string;
  /** Its slug, which prefixes the keys of its steps: `send-reminders.run`. */
  slug: string;
}

export interface NewTable {
  /** Its name in the database: `shipments`. */
  name: string;
  /** Its columns, besides `id`, its key, and `created_at`, which it starts with. */
  columns: { name: string; type: NewFieldType }[];
}

/** Where the tables of a project are, and the file that exports them to drizzle-kit. */
export const TABLES_FOLDER = "packages/db/src/tables";
export const SCHEMA_PATH = "packages/db/src/schema.ts";

/** The columns every new table has, as the generator writes them: its key, and when it was made. */
export const TABLE_OWN_COLUMNS = ["id", "created_at"] as const;

/** The column of each type, as the generator writes it (`fields.ts` of the generator). */
const COLUMN_TYPES: Record<NewFieldType, { pg: string; call: string }> = {
  string: { pg: "text", call: "text()" },
  int: { pg: "integer", call: "integer()" },
  number: { pg: "doublePrecision", call: "doublePrecision()" },
  boolean: { pg: "boolean", call: "boolean()" },
  uuid: { pg: "uuid", call: "uuid()" },
  datetime: { pg: "timestamp", call: "timestamp({ withTimezone: true })" },
};

/** As the definition format wrote event names: words separated by dots. */
const EVENT_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A name in the database, as the definition format wrote those of tables. */
const SQL_NAME = /^[a-z][a-z0-9_]*$/;

/** The folder of a kind under the one chosen: `orders` gives `orders/events`; `orders/events` stays. */
const folderOfKind = (folder: string, kind: "events" | "functions") =>
  folder.slice(folder.lastIndexOf("/") + 1) === kind ? folder : `${folder}/${kind}`;

/** The variable of an event, as the generator names it: `order.shipped` gives `orderShippedEvent`. */
export const eventVariableOf = (name: string) =>
  `${name.replace(/[-_.]+(.)/g, (_match, letter: string) => letter.toUpperCase())}Event`;

/** The file of a new event: `order.shipped` goes in `events/order-shipped.event.ts`. */
/**
 * The name of an event from its label, as the slug of a workflow comes from its name: « Commande
 * créée » gives `commande.creee`. Its words go between points; a word that starts with a digit
 * joins the one before (`lot_2`), and none starts the name.
 */
export function eventNameOf(label: string) {
  const words = label
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    // No mark to take off: two letters in one.
    .replaceAll("œ", "oe")
    .replaceAll("æ", "ae")
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
  const parts: string[] = [];
  for (const word of words) {
    if (!/^[0-9]/.test(word)) parts.push(word);
    else if (parts.length > 0) parts[parts.length - 1] += `_${word}`;
  }
  return parts.join(".");
}

export const eventPathOf = (event: Pick<NewEvent, "folder" | "name">) =>
  `${folderOfKind(event.folder, "events")}/${event.name.replaceAll(".", "-")}.event.ts`;

/** The variable of a table, as the generator names it: `order_items` gives `orderItemsTable`. */
export const tableVariableOf = (name: string) =>
  `${name.replace(/[-_.]+(.)/g, (_match, letter: string) => letter.toUpperCase())}Table`;

/** The file of a new table: `packages/db/src/tables/shipments.table.ts`. */
export const tablePathOf = (name: string) => `${TABLES_FOLDER}/${name}.table.ts`;

/** The class of a new function: `send-reminders` gives `SendReminders`. */
export const functionClassOf = (slug: string) => pascal(slug);

/** The file of a new function: `functions/send-reminders.function.ts`. */
export const functionPathOf = (fn: NewFunction) =>
  `${folderOfKind(fn.folder, "functions")}/${fn.slug}.function.ts`;

/** Why a new event cannot be written as given, or nothing. */
/** Whether a name is one an event can have: words in lowercase between points, `order.shipped`. */
export const isEventName = (name: string) => EVENT_NAME.test(name);

export function checkNewEvent(event: NewEvent): string | undefined {
  if (!APP_SOURCE.test(`${event.folder}/`)) {
    return "Un événement se crée dans le dossier src d'une application (apps/<application>/src).";
  }
  if (event.name.trim() === "") return "Le nom est vide.";
  if (!EVENT_NAME.test(event.name)) {
    return "Le nom s'écrit en mots minuscules, chiffres et _, séparés par des points : order.shipped.";
  }
  const seen = new Set<string>();
  for (const [at, field] of event.fields.entries()) {
    if (field.name.trim() === "") return `Le champ ${at + 1} n'a pas de nom.`;
    if (!FIELD_NAME.test(field.name)) {
      return `Le nom du champ ${field.name} s'écrit en lettres, chiffres et _, sans chiffre au début.`;
    }
    if (seen.has(field.name)) return `Deux champs s'appellent ${field.name}.`;
    seen.add(field.name);
    if (!Object.hasOwn(NEW_FIELD_TYPES, field.type)) {
      return `Le type ${field.type} n'est pas un de ${Object.keys(NEW_FIELD_TYPES).join(", ")}.`;
    }
  }
  return undefined;
}

/** Why a new function cannot be written as given, or nothing. */
export function checkNewFunction(fn: NewFunction): string | undefined {
  if (!APP_SOURCE.test(`${fn.folder}/`)) {
    return "Une fonction se crée dans le dossier src d'une application (apps/<application>/src).";
  }
  if (!isSlug(fn.slug)) {
    return "Le nom s'écrit en minuscules, chiffres et tirets, sans tiret au bout : compute-shipping.";
  }
  return undefined;
}

/** Why a new table cannot be written as given, or nothing. */
export function checkNewTable(table: NewTable): string | undefined {
  if (table.name.trim() === "") return "Le nom est vide.";
  if (!SQL_NAME.test(table.name)) {
    return "Le nom s'écrit en minuscules, chiffres et _, sans chiffre au début : shipments.";
  }
  const own: readonly string[] = TABLE_OWN_COLUMNS;
  const seen = new Set<string>();
  for (const [at, column] of table.columns.entries()) {
    if (column.name.trim() === "") return `La colonne ${at + 1} n'a pas de nom.`;
    if (!SQL_NAME.test(column.name)) {
      return `Le nom de la colonne ${column.name} s'écrit en minuscules, chiffres et _, sans chiffre au début.`;
    }
    if (own.includes(column.name)) return `La table a déjà sa colonne ${column.name}.`;
    if (seen.has(column.name)) return `Deux colonnes s'appellent ${column.name}.`;
    seen.add(column.name);
    if (!Object.hasOwn(COLUMN_TYPES, column.type)) {
      return `Le type ${column.type} n'est pas un de ${Object.keys(COLUMN_TYPES).join(", ")}.`;
    }
  }
  return undefined;
}

/** The text of a new event: its name and the schema of its payload. */
function eventSource(event: NewEvent) {
  const fields = event.fields.map((field) => `${field.name}: ${NEW_FIELD_TYPES[field.type]}`);
  const shape = fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
  const description = event.description?.trim();
  const options = description ? `, { description: ${quoted(description)} }` : "";
  return [
    `import { defineEvent } from ${quoted(ENGINE)};`,
    'import { z } from "zod";',
    "",
    `export const ${eventVariableOf(event.name)} = defineEvent(${quoted(event.name)}, z.object(${shape})${options});`,
    "",
  ].join("\n");
}

/** The text of a new function: its slug, and a first step with nothing in it yet. */
function functionSource(fn: NewFunction) {
  return [
    `import { Step, WorkflowFunction } from ${quoted(ENGINE)};`,
    "",
    `@WorkflowFunction({ slug: ${quoted(fn.slug)} })`,
    `export class ${functionClassOf(fn.slug)} {`,
    "  @Step()",
    "  async run() {}",
    "}",
    "",
  ].join("\n");
}

/**
 * The text of a new table, as the generator writes one: its key made by the database, its columns
 * required, and when each row was made.
 */
function tableSource(table: NewTable) {
  const pg = new Set(["snakeCase", "timestamp", "uuid"]);
  for (const column of table.columns) pg.add(COLUMN_TYPES[column.type].pg);
  return [
    'import { sql } from "drizzle-orm";',
    `import { ${[...pg].toSorted().join(", ")} } from "drizzle-orm/pg-core";`,
    "",
    `export const ${tableVariableOf(table.name)} = snakeCase.table(${quoted(table.name)}, {`,
    "  id: uuid().primaryKey().default(sql`uuidv7()`),",
    ...table.columns.map(
      (column) => `  ${column.name}: ${COLUMN_TYPES[column.type].call}.notNull(),`,
    ),
    "  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),",
    "});",
    "",
  ].join("\n");
}

/** Refuses a name the module imports already, from another file than the new one. */
function checkFree(writer: Writer, name: string, from: string) {
  const imported = importsOf(writer.source)[name];
  if (imported !== undefined && imported !== from) {
    refuse(`Ce module importe déjà ${name} d'un autre fichier.`);
  }
}

/**
 * `variable` in the events the module declares to the engine: in its call of
 * `WorkflowsModule.forFeature`, or in one added to its imports, made when it has none. Whether
 * `WorkflowsModule` is now read, which the caller imports.
 */
function declareEvent(writer: Writer, variable: string): boolean {
  const what = "l'événement";
  const read = moduleIn(writer, what);
  const feature = `WorkflowsModule.forFeature({ events: [${variable}] })`;
  const list = read.settings.get("imports");
  if (list === undefined) {
    // First in the module, as Nest's examples write it.
    const properties = read.object.getChildren("Property");
    const first = properties[0];
    if (!first) {
      append(writer, read.object, properties, `imports: [${feature}]`);
      return true;
    }
    const line = writer.lineAt(first.from);
    const ownLine = writer.text.slice(line.from, first.from).trim() === "";
    writer.change(
      first.from,
      first.from,
      `imports: [${feature}],${ownLine ? `\n${indentOf(line.text)}` : " "}`,
    );
    return true;
  }
  if (list.name !== "ArrayExpression") {
    refuse(
      `Les imports de ce module ne sont pas une liste écrite : déclarez ${what} dans la vue Code.`,
    );
  }
  const items = children(list);
  const call = items.find(
    (item) =>
      item.name === "CallExpression" &&
      writer.source.path(calleeOf(item))?.join(".") === "WorkflowsModule.forFeature",
  );
  if (!call) {
    append(writer, list, items, feature);
    return true;
  }
  const [options] = argumentsOf(call);
  const events =
    options?.name === "ObjectExpression"
      ? writer.source.properties(options).get("events")
      : undefined;
  if (events?.name !== "ArrayExpression") {
    refuse(
      `Les événements que ce module déclare ne sont pas une liste écrite : déclarez ${what} dans la vue Code.`,
    );
  }
  const declared = children(events);
  if (declared.some((item) => writer.source.of(item) === variable)) {
    refuse(`Ce module déclare déjà ${variable}.`);
  }
  append(writer, events, declared, variable);
  return false;
}

/**
 * `export * from "./tables/<name>.table"` in the schema, after those of the other tables. With
 * none, before the first export, and the comment line just above it, which is that export's.
 */
function exportTable(writer: Writer, name: string) {
  const own = `./tables/${name}.table`;
  const { source } = writer;
  const exports = source.top.getChildren("ExportDeclaration");
  const fromOf = (node: (typeof exports)[number]) => source.string(node.getChild("String"));
  if (exports.some((node) => fromOf(node) === own)) refuse(`schema.ts exporte déjà ${own}.`);
  const line = `export * from ${quoted(own)};`;
  const last = exports.filter((node) => fromOf(node)?.startsWith("./tables/")).at(-1);
  if (last) {
    const end = writer.lineAt(last.to).to;
    writer.change(end, end, `\n${line}`);
    return;
  }
  const first = exports[0];
  if (!first) {
    const end = writer.text.length;
    const before = writer.text === "" || writer.text.endsWith("\n") ? "" : "\n";
    writer.change(end, end, `${before}${line}\n`);
    return;
  }
  let at = writer.lineAt(first.from).from;
  if (at > 0) {
    const above = writer.lineAt(at - 1);
    if (above.text.trim().startsWith("//")) at = above.from;
  }
  writer.change(at, at, `${line}\n`);
}

/** Runs `write`, a refusal given back as one. */
function creation(write: () => WrittenFile[]): Creation {
  try {
    return { files: write() };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/**
 * Writes a new event: its file, and its declaration in `module`. The files are not formatted: the
 * API formats what it saves.
 */
export function createEvent(event: NewEvent, module: { path: string; text: string }): Creation {
  const refusal = checkNewEvent(event);
  if (refusal) return { refused: refusal };
  return creation(() => {
    const path = eventPathOf(event);
    const own = aliasOf(path)!;
    const variable = eventVariableOf(event.name);
    let [text] = edited(module.path, module.text, (writer) => {
      checkFree(writer, variable, own);
      syncImports(writer, [], [variable], own);
    });
    let engine: boolean;
    [text, engine] = edited(module.path, text, (writer) => declareEvent(writer, variable));
    if (engine) {
      [text] = edited(module.path, text, (writer) =>
        syncImports(writer, [], ["WorkflowsModule"], WORKFLOWS),
      );
    }
    return [
      { path, text: eventSource(event), added: true },
      { path: module.path, text, added: false },
    ];
  });
}

/**
 * Writes a new function: its file, and its class in the providers of `module`. The files are not
 * formatted: the API formats what it saves.
 */
export function createFunction(fn: NewFunction, module: { path: string; text: string }): Creation {
  const refusal = checkNewFunction(fn);
  if (refusal) return { refused: refusal };
  return creation(() => {
    const path = functionPathOf(fn);
    const own = aliasOf(path)!;
    const className = functionClassOf(fn.slug);
    let [text] = edited(module.path, module.text, (writer) => {
      moduleIn(writer, "la fonction");
      checkFree(writer, className, own);
      syncImports(writer, [], [className], own);
    });
    [text] = edited(module.path, text, (writer) =>
      addToModule(writer, moduleIn(writer, "la fonction"), "providers", className, "la fonction"),
    );
    return [
      { path, text: functionSource(fn), added: true },
      { path: module.path, text, added: false },
    ];
  });
}

/**
 * Writes a new table: its file, and its export in `schema`, which drizzle-kit reads. The migration
 * is not written: drizzle-kit writes it from the schema. The files are not formatted: the API
 * formats what it saves.
 */
export function createTable(table: NewTable, schema: { path: string; text: string }): Creation {
  const refusal = checkNewTable(table);
  if (refusal) return { refused: refusal };
  return creation(() => {
    const [text] = edited(schema.path, schema.text, (writer) => exportTable(writer, table.name));
    return [
      { path: tablePathOf(table.name), text: tableSource(table), added: true },
      { path: schema.path, text, added: false },
    ];
  });
}
