import type { Column, Field, Fields } from "@repo/definition";

import { tableVariable } from "./names";
import { Imports, json, propertyName } from "./source";

/**
 * Where a field is read. A date is a `Date` in the workflow and a string on the wire; what comes
 * in a URL is text, so numbers and booleans are converted.
 */
export type Place = "workflow" | "payload" | "body" | "url" | "response";

function bounds(field: { min?: number | undefined; max?: number | undefined }) {
  const min = field.min === undefined ? "" : `.min(${field.min})`;
  const max = field.max === undefined ? "" : `.max(${field.max})`;
  return min + max;
}

function datetimeSchema(place: Place) {
  switch (place) {
    case "workflow":
      return "z.iso.datetime().pipe(z.coerce.date())";
    case "payload":
      return "z.date()";
    default:
      return "z.iso.datetime()";
  }
}

function baseSchema(field: Field, place: Place) {
  const inUrl = place === "url";
  // A response gives what is stored: bounds are for what comes in.
  const limited = (schema: string, limits: Parameters<typeof bounds>[0]) =>
    place === "response" ? schema : schema + bounds(limits);
  switch (field.type) {
    case "uuid":
      return "z.uuid()";
    case "string":
      return limited("z.string()", field);
    case "int":
      return limited(inUrl ? "z.coerce.number().int()" : "z.int()", field);
    case "number":
      return limited(inUrl ? "z.coerce.number()" : "z.number()", field);
    case "boolean":
      return inUrl ? "z.stringbool()" : "z.boolean()";
    case "datetime":
      return datetimeSchema(place);
    case "enum":
      return `z.enum(${json(field.values)})`;
    case "json":
      return "z.any()";
  }
}

function defaultSource(field: Field, place: Place) {
  const isDate = field.type === "datetime" && (place === "workflow" || place === "payload");
  return isDate ? `new Date(${json(field.default)})` : json(field.default);
}

/** The Zod schema of one field. */
export function fieldSchema(field: Field, place: Place) {
  const base = baseSchema(field, place);
  if (place === "response") {
    // An optional column, or a field that defaults to null, holds null; an optional input, or a
    // field a piece of code leaves out, is missing.
    return field.optional || field.default === null ? `${base}.nullish()` : base;
  }
  if (field.default === null) {
    return `${base}.nullable().default(null)`;
  }
  if (field.default !== undefined) {
    return `${base}.default(${defaultSource(field, place)})`;
  }
  return `${base}${field.optional ? ".optional()" : ""}`;
}

export function objectSchema(fields: Fields, place: Place) {
  const entries = Object.entries(fields).map(
    ([name, field]) => `${propertyName(name)}: ${fieldSchema(field, place)}`,
  );
  return `z.object({ ${entries.join(", ")} })`;
}

function columnType(column: Column, imports: Imports) {
  const pg = (name: string) => imports.add("drizzle-orm/pg-core", name);
  switch (column.type) {
    case "uuid":
      return `${pg("uuid")}()`;
    case "string":
      return `${pg("text")}()`;
    case "int":
      return `${pg("integer")}()`;
    case "number":
      return `${pg("doublePrecision")}()`;
    case "boolean":
      return `${pg("boolean")}()`;
    case "datetime":
      return `${pg("timestamp")}({ withTimezone: true })`;
    case "json":
      return `${pg("jsonb")}().$type<any>()`;
    case "enum":
      return `${pg("text")}({ enum: ${json(column.values)} })`;
  }
}

function columnSource(column: Column, imports: Imports, tableId: string) {
  let source = columnType(column, imports);
  if (!column.optional) {
    source += ".notNull()";
  }
  if (column.default !== undefined && column.default !== null) {
    const isDate = column.type === "datetime";
    source += `.default(${isDate ? `new Date(${json(column.default)})` : json(column.default)})`;
  }
  if (column.unique) {
    source += ".unique()";
  }
  if (column.references) {
    const target = tableVariable(column.references);
    if (column.references !== tableId) {
      imports.add(`./${column.references}.table`, target);
    }
    // Typed: a table that references itself would otherwise have an implicit any.
    imports.add("drizzle-orm/pg-core", "type AnyPgColumn");
    source += `.references((): AnyPgColumn => ${target}.id)`;
  }
  return source;
}

/**
 * A text of the definition as a doc comment, on one line: a `*` followed by `/` would end the
 * comment and turn the rest into code.
 */
function docComment(text: string) {
  return `/** ${text.replaceAll("*/", "*\\/").replace(/\s+/g, " ").trim()} */`;
}

/** One table, as it would be written by hand in `packages/db/src/tables`. */
export function tableSource(table: {
  id: string;
  label?: string | undefined;
  columns: Record<string, Column>;
}) {
  const imports = new Imports();
  imports.add("drizzle-orm", "sql");
  const pg = (name: string) => imports.add("drizzle-orm/pg-core", name);
  const columns = Object.entries(table.columns).map(
    ([name, column]) => `${propertyName(name)}: ${columnSource(column, imports, table.id)},`,
  );
  const declaration = [
    table.label ? docComment(table.label) : "",
    `export const ${tableVariable(table.id)} = ${pg("snakeCase")}.table(${json(table.id)}, {`,
    `id: ${pg("uuid")}().primaryKey().default(sql\`uuidv7()\`),`,
    ...columns,
    `created_at: ${pg("timestamp")}({ withTimezone: true }).notNull().defaultNow(),`,
    "});",
  ];
  return [imports.toString(), "", ...declaration].join("\n");
}
