import type { SyntaxNode } from "@lezer/common";

import { setProperty } from "./edit-options";
import { constrainField, constraintsOf, fieldAt, leadOf } from "./edit-schema";
import { IDENTIFIER, quoted, refuse, same, type Writer, written } from "./edit-writer";
import { constants, settingOf } from "./read-file";
import {
  apply,
  chainOf,
  isUnique,
  type Method,
  type Read,
  readOf,
  shapeOf,
  UNIQUE_TYPES,
} from "./schema-fields";
import { argumentsOf, type Source } from "./syntax";
import type { SchemaField } from "./types";
import { calleeOf } from "./workflow";

// The fields of a zod schema as a field table changes them (G3: the payload of an event, the input
// of a workflow): one added, renamed, given another type, made a list or one that may be left
// out, documented, or taken off. As the writer of constraints (edit-schema.ts), it reads the field as the
// reader does, and changes only what says what changes: the rest of its zod stays as written.

/**
 * The types a field table gives a field: those the reader reads, but code, and those a column
 * has too, which zod writes with a constructor of their own: an integer, an uuid, a day, a moment.
 * One list with the columns and the fields of a new event (test of 2026-12-13, J15).
 */
export type FieldKind =
  | "text"
  | "int"
  | "number"
  | "boolean"
  | "uuid"
  | "date"
  | "datetime"
  | "enum"
  | "object";

/**
 * The type of a field as its row says it; none for one in code. A text that is an uuid, a day
 * or a moment is that, and a whole number is an integer: zod writes each with its constructor
 * (`z.uuid()`, `z.iso.date()`, `z.iso.datetime()`, `z.int()`), and a column has each.
 */
export function fieldKindOf(field: Pick<SchemaField, "type" | "format" | "int">) {
  switch (field.type) {
    case "code":
      return undefined;
    case "text":
      return field.format === "uuid" || field.format === "date" || field.format === "datetime"
        ? field.format
        : "text";
    case "number":
      return field.int ? "int" : "number";
    default:
      return field.type;
  }
}

/** What the reader reads of what a kind writes: « Sans doublon » stays on a list it keeps. */
const READ_AS: Record<FieldKind, string> = {
  text: "text",
  int: "number",
  number: "number",
  boolean: "boolean",
  uuid: "text",
  // A day stays as it was: « Sans doublon » goes, as before.
  date: "date",
  datetime: "text",
  enum: "enum",
  object: "object",
};

/** A field as the reader read it: where its zod starts, and that zod. */
export interface FieldAt {
  at: number;
  code: string;
}

/**
 * The schema a field is added to: that of an event of the file, or the input of a workflow, each
 * by its place among those of the file, from 0.
 */
export type SchemaOwner = { event: number } | { workflow: number };

/**
 * An edit of the fields of a schema. A new field is a text, named as given. Another type drops the
 * constraints of the old one; a list of values takes its values (one at least). Refused, in
 * French, when the field holds what the change would leave wrong: a rule in code, a default.
 */
export type FieldEdit =
  | { kind: "field-add"; to: SchemaOwner; name: string }
  /** A field added to the object a field holds, or holds a list of: `address`, `items[]`. */
  | ({ kind: "field-add-in"; name: string } & FieldAt)
  | ({ kind: "field-name"; name: string } & FieldAt)
  | ({ kind: "field-type"; type: FieldKind; values?: string[] } & FieldAt)
  | ({ kind: "field-array"; array: boolean } & FieldAt)
  | ({ kind: "field-optional"; optional: boolean } & FieldAt)
  /** Its documentation, `.describe("…")`: taken off when there is no text. */
  | ({ kind: "field-describe"; description: string } & FieldAt)
  | ({ kind: "field-remove" } & FieldAt);

/**
 * The constructor of each type, as zod 4 writes it. A date is a day, `"2027-03-17"`, as JSON gives
 * it: the input of a workflow and the payload of an event come as JSON, which has no Date, so that
 * `z.date()` refused every request (test of 2026-12-13, J14).
 */
const CONSTRUCTORS: Record<FieldKind, string> = {
  text: "string",
  int: "int",
  number: "number",
  boolean: "boolean",
  uuid: "uuid",
  date: "iso.date",
  datetime: "iso.datetime",
  enum: "enum",
  object: "object",
};

/** The methods that end a field's zod and say how it is given: they stay whatever it holds. */
const TAIL = new Set([
  "optional",
  "nullable",
  "nullish",
  "default",
  "prefault",
  "catch",
  "describe",
  "meta",
]);
/** Of those, a value given in its place: of the field's type, list or not. */
const DEFAULTS = new Set(["default", "prefault", "catch"]);
/** Of those, its documentation. */
const DOCUMENTS = new Set(["describe", "meta"]);
const OBJECTS = new Set(["object", "strictObject", "looseObject"]);

const IN_CODE = "Ce champ s'écrit en code : il se change dans la vue Code.";
const HAS_DEFAULT = "Ce champ a une valeur par défaut : il se change dans la vue Code.";

export function editField(writer: Writer, edit: FieldEdit) {
  switch (edit.kind) {
    case "field-add":
      addField(writer, edit.to, edit.name);
      break;
    case "field-add-in":
      addFieldIn(writer, edit, edit.name);
      break;
    case "field-name":
      renameField(writer, edit, edit.name);
      break;
    case "field-remove":
      removeField(writer, edit);
      break;
    case "field-type":
      retype(writer, edit, edit.type, edit.values);
      break;
    case "field-array":
      setArray(writer, edit, edit.array);
      break;
    case "field-optional":
      setOptional(writer, edit, edit.optional);
      break;
    case "field-describe":
      describeField(writer, edit, edit.description);
      break;
  }
}

/** The property of a field, its key and the object it is in. */
function propertyOf(writer: Writer, field: FieldAt) {
  const { source } = writer;
  const property = fieldAt(source, field.at, field.code).parent;
  const object = property?.parent;
  const key = property?.firstChild;
  const entry = property && source.entry(property);
  if (
    !property ||
    object?.name !== "ObjectExpression" ||
    !key ||
    !entry ||
    !["PropertyDefinition", "String", "Number"].includes(key.name)
  ) {
    return refuse(IN_CODE);
  }
  return { property, object, key, name: entry.key };
}

/** A name a field can take in `object`: one it has not, which keeps the object an object. */
function checkFieldName(name: string, object: SyntaxNode, source: Source, except?: SyntaxNode) {
  if (name.trim() === "") refuse("Un champ a un nom.");
  if (name !== name.trim()) refuse("Un nom de champ ne commence ni ne finit par une espace.");
  // `{ __proto__: … }` gives the object its prototype: no field of that name.
  if (name === "__proto__") refuse("« __proto__ » ne nomme pas un champ.");
  for (const property of object.getChildren("Property")) {
    if (except && same(property, except)) continue;
    if (source.entry(property)?.key === name) refuse(`Ce schéma a déjà un champ ${name}.`);
  }
}

/** A key as the formatter writes it: as it is when it can be, else as a string. */
const keyOf = (name: string) => (IDENTIFIER.test(name) ? name : quoted(name));

function renameField(writer: Writer, field: FieldAt, name: string) {
  const { property, object, key, name: current } = propertyOf(writer, field);
  if (current === name) return;
  checkFieldName(name, object, writer.source, property);
  writer.change(key.from, key.to, keyOf(name));
}

function removeField(writer: Writer, field: FieldAt) {
  const { object, name } = propertyOf(writer, field);
  setProperty(writer, object, name, undefined, () => writer.change(object.from, object.to, "{}"));
}

/**
 * The object literal of the schema a field is added to, and its zod: the second argument of
 * `defineEvent`, or the `input` of a workflow's settings, in place or in a constant of the file.
 * Refused when it is not read field by field: `added` are what would be added to it.
 */
function schemaOf(writer: Writer, to: SchemaOwner, added = "ses champs") {
  const { source } = writer;
  let schema: SyntaxNode | null | undefined;
  if ("event" in to) {
    const events = constants(source).filter(
      ({ value }) =>
        value.name === "CallExpression" &&
        source.path(calleeOf(value))?.join(".") === "defineEvent",
    );
    const event = events[to.event] ?? refuse("Cet événement n'est plus dans le code.");
    schema = argumentsOf(event.value)[1];
  } else {
    const workflow =
      writer.workflows[to.workflow] ?? refuse("Ce workflow n'est plus dans le code.");
    const input = settingOf(source, workflow.object, "input");
    schema =
      input?.name === "VariableName"
        ? constants(source).find(({ name }) => name === source.of(input))?.value
        : input;
  }
  const chain = schema && chainOf(schema, source);
  const object = chain?.args[0];
  if (!schema || !chain || !shapeOf(schema, source) || !OBJECTS.has(chain.head) || !object) {
    refuse(`Ce schéma ne se lit pas champ par champ : ${added} s'ajoutent dans la vue Code.`);
  }
  return { object, chain };
}

function addField(writer: Writer, to: SchemaOwner, name: string) {
  const { object } = schemaOf(writer, to);
  // The namespace the schema is written with: `z.object` gives `z.string()`.
  const call = object.parent?.parent;
  const zod = (call && writer.source.path(calleeOf(call))?.[0]) ?? refuse(IN_CODE);
  insertField(writer, object, zod, name);
}

/** Adds a field to the object a field holds, or holds a list of, after its other fields. */
function addFieldIn(writer: Writer, field: FieldAt, name: string) {
  const { read, value } = anatomyOf(writer, field);
  const object = value.chain.args[0];
  // An object the reader reads field by field: `z.object({ … })` of plain properties.
  if (
    read.type !== "object" ||
    read.fields === undefined ||
    !OBJECTS.has(value.chain.head) ||
    object?.name !== "ObjectExpression"
  ) {
    refuse(
      "Ce champ n'est pas un objet lu champ par champ : ses champs s'ajoutent dans la vue Code.",
    );
  }
  const zod = writer.source.path(value.chain.callee)?.[0] ?? refuse(IN_CODE);
  insertField(writer, object, zod, name);
}

/** A new field of `object`, a text named as given, after the others. */
function insertField(writer: Writer, object: SyntaxNode, zod: string, name: string) {
  checkFieldName(name, object, writer.source);
  setProperty(writer, object, name, `${zod}.${CONSTRUCTORS.text}()`, () => {}, {
    written: keyOf(name),
  });
}

/** A field's zod as the reader reads it: its constructor, then its methods. */
type Chain = NonNullable<ReturnType<typeof chainOf>>;

/** A field's zod, in its parts: what it holds, its list, and how it is given. */
interface Anatomy {
  read: Read;
  chain: Chain;
  /** What it holds: where its zod is, apart from its list, its constructor and its methods. */
  value: { from: number; to: number; chain: Chain };
  /**
   * Its list, when it is one: `z.array(…)` (`wraps`) or `.array()`, from it, and the methods
   * called on it before the tail.
   */
  list?: { from: number; to: number; wraps: boolean; methods: readonly Method[] };
  /** The methods that end it and say how it is given: optional, a default, its documentation. */
  tail: readonly Method[];
  /** The methods of the field itself, after its list when it is one: where `.optional()` is. */
  own: readonly Method[];
  /** Where the methods before the tail end. */
  end: number;
}

function anatomyOf(writer: Writer, field: FieldAt): Anatomy {
  const { source } = writer;
  const node = fieldAt(source, field.at, field.code);
  const read = readOf(node, source);
  const chain = chainOf(node, source);
  if (!read || !chain || read.type === "code") return refuse(IN_CODE);
  if (chain.head === "optional") {
    refuse("Ce champ est écrit z.optional(…) : il se change dans la vue Code.");
  }
  let start = chain.methods.length;
  while (start > 0 && TAIL.has(chain.methods[start - 1]?.name ?? "")) start -= 1;
  const body = chain.methods.slice(0, start);
  const tail = chain.methods.slice(start);
  const end = body.at(-1)?.to ?? chain.call.to;
  if (chain.head === "array") {
    // `z.array(z.string().min(3)).min(1)`: what it holds is the argument.
    const element = chain.args[0];
    const inner = element && chainOf(element, source);
    if (!element || !inner) return refuse(IN_CODE);
    return {
      read,
      chain,
      value: { from: element.from, to: element.to, chain: inner },
      list: { from: chain.call.from, to: end, wraps: true, methods: body },
      tail,
      own: chain.methods,
      end,
    };
  }
  if (read.array) {
    // `z.string().min(3).array().min(1)`: what it holds is before `.array()`.
    const index = body.findIndex((method) => method.name === "array");
    const array = body[index];
    if (!array) return refuse(IN_CODE);
    return {
      read,
      chain,
      value: {
        from: node.from,
        to: array.from,
        chain: { ...chain, methods: body.slice(0, index) },
      },
      list: { from: array.from, to: end, wraps: false, methods: body.slice(index + 1) },
      tail,
      own: chain.methods.slice(index + 1),
      end,
    };
  }
  return {
    read,
    chain,
    value: { from: node.from, to: end, chain: { ...chain, methods: body } },
    tail,
    own: chain.methods,
    end,
  };
}

/**
 * Where a rule in code added to a field goes, or to its schema on all its fields: at the end of its
 * zod, before how it is given (`.optional()`, a default, its documentation); with the lead of its
 * methods, on a line of its own in a chain on several lines.
 */
export function ruleSpot(writer: Writer, on: FieldAt | SchemaOwner) {
  let methods: readonly Method[];
  let tail: readonly Method[];
  let end: number;
  if ("at" in on) {
    const anatomy = anatomyOf(writer, on);
    ({ tail, end } = anatomy);
    methods = anatomy.chain.methods;
  } else {
    const { chain } = schemaOf(writer, on, "ses règles");
    methods = chain.methods;
    let start = methods.length;
    while (start > 0 && TAIL.has(methods[start - 1]?.name ?? "")) start -= 1;
    tail = methods.slice(start);
    end = methods[start - 1]?.to ?? chain.call.to;
  }
  const near = tail[0] ?? methods.at(-1);
  return { at: end, lead: near ? leadOf(near, writer.source) : "" };
}

/** Whether a method of a layer is a rule in code: one the reader does not read as a constraint. */
function hasRules(methods: readonly Method[], type: Read["type"], items: boolean, source: Source) {
  return methods.some((method) => {
    if (DOCUMENTS.has(method.name)) return false;
    const probe: Read = items ? { type, array: true } : { type };
    return apply(probe, method, source) !== "read";
  });
}

function checkValues(values: readonly string[] | undefined): asserts values is string[] {
  if (!values || values.length === 0) refuse("Une liste de valeurs en a au moins une.");
  if (values.some((value) => value === "")) refuse("Une valeur de la liste n'est pas vide.");
  if (new Set(values).size !== values.length) refuse("Chaque valeur de la liste est unique.");
}

/**
 * Gives a field another type: its constructor is the new type's, and the constraints of the old
 * one go; its list, whether it may be left out and its documentation stay. « Sans doublon » stays
 * on a list of texts, numbers, values or booleans, and goes on another: `new Set` would tell two
 * dates or two objects apart even when they hold the same.
 */
function retype(writer: Writer, field: FieldAt, type: FieldKind, values?: string[]) {
  const { source } = writer;
  const { read, value, list, tail } = anatomyOf(writer, field);
  // Its fields would go with it: an object changes its type here only while it has none.
  if (read.type === "object" && type !== "object" && read.fields?.length !== 0) {
    refuse("Ce champ est un objet : son type se change dans la vue Code.");
  }
  // A day is a text in that format to the reader, and a date to the table; `z.date()` is
  // written again as one.
  if (fieldKindOf(read) === type && !(type === "date" && read.type === "date")) return;
  // An integer and a number are both numbers: their constraints stay, and only « entier »
  // changes, as the popover's « Nombre entier » changes it.
  if (read.type === "number" && READ_AS[type] === "number") {
    const { int: _int, ...others } = constraintsOf(read);
    constrainField(writer, {
      at: field.at,
      code: field.code,
      constraints: type === "int" ? { ...others, int: true } : others,
    });
    return;
  }
  if (type === "enum") checkValues(values);
  const callee = value.chain.callee;
  const path = source.path(callee) ?? [];
  if (path.includes("coerce")) {
    refuse("Ce champ est écrit z.coerce : son type se change dans la vue Code.");
  }
  // Code written for the old type: the new one may not take it, and the tool would not know.
  if (
    hasRules(value.chain.methods, read.type, false, source) ||
    (list && hasRules(list.methods, read.type, true, source))
  ) {
    refuse("Ce champ a des règles en code : son type se change dans la vue Code.");
  }
  if (tail.some((method) => DEFAULTS.has(method.name))) refuse(HAS_DEFAULT);
  const args =
    type === "enum" && values
      ? `[${values.map(quoted).join(", ")}]`
      : type === "object"
        ? "{}"
        : "";
  // Its documentation, said of what it holds, stays with it.
  const kept = value.chain.methods
    .filter((method) => DOCUMENTS.has(method.name))
    .map((method) => source.text.slice(method.from, method.to))
    .join("");
  writer.change(value.from, value.to, `${path[0]}.${CONSTRUCTORS[type]}(${args})${kept}`);
  if (list && !UNIQUE_TYPES.has(READ_AS[type])) {
    for (const method of list.methods) {
      if (isUnique(method, source)) writer.change(method.from, method.to, "");
    }
  }
}

/**
 * Makes a field a list of what it holds, `.array()` before how it is given, or takes its list
 * away with the bounds of its elements.
 */
function setArray(writer: Writer, field: FieldAt, array: boolean) {
  const { source } = writer;
  const { read, chain, value, list, tail, end } = anatomyOf(writer, field);
  if ((read.array === true) === array) return;
  // A default is a list, or not: the other would not do.
  if (tail.some((method) => DEFAULTS.has(method.name))) refuse(HAS_DEFAULT);
  if (array) {
    const near = tail[0] ?? chain.methods.at(-1);
    writer.change(end, end, `${near ? leadOf(near, source) : ""}.array()`);
    return;
  }
  if (!list) return refuse(IN_CODE);
  if (hasRules(list.methods, read.type, true, source)) {
    refuse("Ce tableau a des règles en code : il se change dans la vue Code.");
  }
  writer.change(list.from, list.to, list.wraps ? source.text.slice(value.from, value.to) : "");
}

/**
 * Makes a field one that may be left out, `.optional()` before its documentation, or one that
 * may not, its `.optional()` gone; refused while a default leaves it out anyway.
 */
function setOptional(writer: Writer, field: FieldAt, optional: boolean) {
  const { source } = writer;
  const { read, chain, own } = anatomyOf(writer, field);
  if ((read.optional === true) === optional) return;
  if (optional) {
    let index = chain.methods.length;
    while (index > 0 && DOCUMENTS.has(chain.methods[index - 1]?.name ?? "")) index -= 1;
    const at = chain.methods[index - 1]?.to ?? chain.call.to;
    const near = chain.methods[index] ?? chain.methods[index - 1];
    writer.change(at, at, `${near ? leadOf(near, source) : ""}.optional()`);
    return;
  }
  if (read.defaultCode !== undefined) {
    refuse("Ce champ a une valeur par défaut : il reste facultatif tant qu'elle est là.");
  }
  const optionals = own.filter((method) => method.name === "optional");
  if (optionals.length === 0) refuse(IN_CODE);
  for (const method of optionals) writer.change(method.from, method.to, "");
}

/**
 * Writes the documentation of a field: the text of the `.describe(…)` it has, else a new one at
 * the end of its zod, after how it is given; with no text, each of them taken off, that of what a
 * list holds too. Refused when the code gives it otherwise than as a text.
 */
function describeField(writer: Writer, field: FieldAt, description: string) {
  const { source } = writer;
  const { read, chain, value, list } = anatomyOf(writer, field);
  const text = description.replace(/\r\n?/g, "\n").trim();
  if (text === (read.description ?? "") && read.descriptionCode === undefined) return;
  // In the order zod reads them: what a list written `z.array(…)` holds first.
  const methods = list?.wraps ? [...value.chain.methods, ...chain.methods] : chain.methods;
  const describes = methods.filter((method) => method.name === "describe");
  if (
    methods.some((method) => method.name === "meta") ||
    describes.some((method) => source.string(method.args[0]) === undefined)
  ) {
    refuse("Sa documentation est écrite en code : elle se change dans la vue Code.");
  }
  const last = describes.at(-1);
  if (text === "") {
    for (const method of describes) writer.change(method.from, method.to, "");
    return;
  }
  const argument = last?.args[0];
  if (argument) {
    writer.change(argument.from, argument.to, written(text));
    return;
  }
  const end = chain.methods.at(-1);
  const at = end?.to ?? chain.call.to;
  writer.change(at, at, `${end ? leadOf(end, source) : ""}.describe(${written(text)})`);
}
