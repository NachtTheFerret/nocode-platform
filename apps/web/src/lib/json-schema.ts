import type { SchemaField as IndexedField } from "@repo/element-index";

import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";

// What the console reads of a JSON Schema from the OpenAPI of an API: the fields of a body or of
// a response, in words, and a value that fits it for an example of a call.

/** A JSON Schema, as the platform relays it: whatever the document said, never checked. */
export type JsonSchema = Record<string, unknown>;

/** A field of a body or a response, its place in the object written as a path: `lines[].sku`. */
export interface SchemaField {
  path: string;
  type: string;
  required: boolean;
  description: string | null;
  /** Bounds, a pattern, the values it takes: « 1 au moins », « un de : a, b ». */
  rules: string[];
}

const isSchema = (value: unknown): value is JsonSchema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A format in words; one that is not here reads as it is written, `uuid` among them. */
const FORMATS: Record<string, string> = wordsOf(
  ["date-time", "date", "time", "email", "uri", "url"] as const,
  (format) => i18n.t(`routes:format.${format}`),
);

/** « texte ou null » */
const orOf = (words: string[]) =>
  words.reduce((first, second) => i18n.t("routes:type.or", { first, second }));

/** The type of a schema in words: « texte », « entier », « liste d'objets », « uuid ou null ». */
export function typeOf(schema: JsonSchema): string {
  if (schema["x-recursive"] === true) {
    return typeof schema.title === "string"
      ? i18n.t("routes:type.recursive", { name: schema.title })
      : i18n.t("routes:type.object");
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    const options = schema[key];
    if (Array.isArray(options) && options.length > 0) {
      const types = [...new Set(options.filter(isSchema).map(typeOf))];
      return types.length === 0 ? "" : orOf(types);
    }
  }
  const nullable = schema.nullable === true;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const words = types
    .filter((type): type is string => typeof type === "string")
    .map((type) => {
      switch (type) {
        case "string":
          return typeof schema.format === "string"
            ? (FORMATS[schema.format] ?? schema.format)
            : i18n.t("routes:type.text");
        case "integer":
          return i18n.t("routes:type.integer");
        case "number":
          return i18n.t("routes:type.number");
        case "boolean":
          return i18n.t("routes:type.boolean");
        case "array":
          return isSchema(schema.items)
            ? i18n.t("routes:type.listOf", { type: typeOf(schema.items) })
            : i18n.t("routes:type.list");
        case "object":
          return i18n.t("routes:type.object");
        case "null":
          return "null";
        default:
          return type;
      }
    });
  if (words.length === 0) {
    words.push(i18n.t(Array.isArray(schema.enum) ? "routes:type.value" : "routes:type.anyValue"));
  }
  if (nullable && !words.includes("null")) {
    words.push("null");
  }
  return orOf(words);
}

/** What a schema asks of a value besides its type. */
export function rulesOf(schema: JsonSchema): string[] {
  const rules: string[] = [];
  if (Array.isArray(schema.enum)) {
    rules.push(
      i18n.t("routes:rule.oneOf", {
        values: schema.enum.map((value) => JSON.stringify(value)).join(", "),
      }),
    );
  }
  const bound = (key: string, words: (value: number) => string) => {
    const value = schema[key];
    if (typeof value === "number") {
      rules.push(words(value));
    }
  };
  bound("minimum", (value) => i18n.t("routes:rule.minimum", { value: String(value) }));
  bound("maximum", (value) => i18n.t("routes:rule.maximum", { value: String(value) }));
  bound("exclusiveMinimum", (value) => i18n.t("routes:rule.above", { value: String(value) }));
  bound("exclusiveMaximum", (value) => i18n.t("routes:rule.below", { value: String(value) }));
  bound("minLength", (count) => i18n.t("routes:rule.minCharacters", { count }));
  bound("maxLength", (count) => i18n.t("routes:rule.maxCharacters", { count }));
  bound("minItems", (count) => i18n.t("routes:rule.minItems", { count }));
  bound("maxItems", (count) => i18n.t("routes:rule.maxItems", { count }));
  if (typeof schema.pattern === "string") {
    rules.push(i18n.t("routes:rule.pattern", { pattern: schema.pattern }));
  }
  if (schema.default !== undefined) {
    rules.push(i18n.t("routes:rule.default", { value: JSON.stringify(schema.default) }));
  }
  return rules;
}

/** The properties of an object schema, and those it requires. */
function propertiesOf(schema: JsonSchema) {
  const properties = isSchema(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return Object.entries(properties)
    .filter((entry): entry is [string, JsonSchema] => isSchema(entry[1]))
    .map(([name, property]) => ({ name, property, required: required.has(name) }));
}

/**
 * The fields of an object, those of its objects and of the items of its lists after them, each
 * by its path: `customer.email`, `lines[].sku`. Ten levels at most; a schema met again inside
 * itself is not followed.
 */
export function fieldsOf(schema: JsonSchema, prefix = "", depth = 0): SchemaField[] {
  if (depth > 10 || schema["x-recursive"] === true) {
    return [];
  }
  return propertiesOf(schema).flatMap(({ name, property, required }) => {
    const path = `${prefix}${name}`;
    const field: SchemaField = {
      path,
      type: typeOf(property),
      required,
      description: typeof property.description === "string" ? property.description : null,
      rules: rulesOf(property),
    };
    const items =
      property.type === "array" && isSchema(property.items) ? property.items : undefined;
    const nested = items ?? property;
    const inner = isSchema(nested.properties)
      ? fieldsOf(nested, `${path}${items ? "[]" : ""}.`, depth + 1)
      : [];
    return [field, ...inner];
  });
}

/**
 * A value the fields of a schema accept, as the index of a branch reads them: those it asks for,
 * each of its type. The test mode starts the payload of an event from it, where it had `{}` (J40).
 */
export function exampleOfFields(
  fields: readonly IndexedField[],
  parent?: string,
): Record<string, unknown> {
  return Object.fromEntries(
    fields
      .filter((field) => field.parent === parent && field.optional !== true)
      .map((field) => {
        const path = parent === undefined ? field.name : `${parent}.${field.name}`;
        const one = exampleOfField(field, () =>
          exampleOfFields(fields, field.array ? `${path}[]` : path),
        );
        return [field.name, field.array ? [one] : one];
      }),
  );
}

/**
 * `example` holding what `match` asks, as `payload @> match` of Postgres reads it: an object of the
 * match is filled in, key by key; any other value takes the place of the example's.
 */
export function matching(example: unknown, match: unknown): unknown {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (match === undefined) return example;
  if (!isObject(match)) return match;
  const filled = isObject(example) ? { ...example } : {};
  for (const [key, value] of Object.entries(match)) {
    filled[key] = matching(filled[key], value);
  }
  return filled;
}

function exampleOfField(field: IndexedField, inner: () => unknown): unknown {
  switch (field.type) {
    case "text":
      return exampleOf({
        type: "string",
        // The index says `datetime` as zod does; JSON Schema, `date-time`.
        ...(field.format && { format: field.format === "datetime" ? "date-time" : field.format }),
      });
    case "number":
      return field.min === undefined ? 1 : field.min.value + (field.min.exclusive ? 1 : 0);
    case "boolean":
      return true;
    case "date":
      return exampleOf({ type: "string", format: "date-time" });
    case "enum":
      return field.values?.[0] ?? i18n.t("routes:example.text");
    case "object":
      return inner();
    default:
      // Written in code: nothing to guess from.
      return null;
  }
}

/** A value that fits `schema`: its example or default, else one of its type. */
export function exampleOf(schema: JsonSchema, depth = 0): unknown {
  if (schema.example !== undefined) {
    return schema.example;
  }
  if (schema.default !== undefined) {
    return schema.default;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum[0];
  }
  if (depth > 6 || schema["x-recursive"] === true) {
    return {};
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    const options = schema[key];
    if (Array.isArray(options)) {
      const first = options.find((option) => isSchema(option) && option.type !== "null");
      if (isSchema(first)) {
        return exampleOf(first, depth + 1);
      }
    }
  }
  const type = Array.isArray(schema.type)
    ? schema.type.find((item) => item !== "null")
    : schema.type;
  switch (type) {
    case "string":
      switch (schema.format) {
        case "uuid":
          return "00000000-0000-0000-0000-000000000000";
        case "date-time":
          return "2026-01-01T09:00:00Z";
        case "date":
          return "2026-01-01";
        case "email":
          return i18n.t("routes:example.email");
        case "uri":
        case "url":
          return i18n.t("routes:example.url");
        default:
          return i18n.t("routes:example.text");
      }
    case "integer":
    case "number":
      return typeof schema.minimum === "number" ? schema.minimum : 1;
    case "boolean":
      return true;
    case "array":
      return isSchema(schema.items) ? [exampleOf(schema.items, depth + 1)] : [];
    case "object":
    case undefined: {
      const properties = propertiesOf(schema);
      // Those it asks for; all of them when it asks for none.
      const shown = properties.some((item) => item.required)
        ? properties.filter((item) => item.required)
        : properties;
      return Object.fromEntries(
        shown.map(({ name, property }) => [name, exampleOf(property, depth + 1)]),
      );
    }
    default:
      return null;
  }
}
