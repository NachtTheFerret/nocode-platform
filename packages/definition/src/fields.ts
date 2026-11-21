import { z } from "zod";

/**
 * Tables, columns, steps and fields: names that end up as they are in the generated code, and in
 * the expressions.
 */
export const identifier = z.string().regex(/^[a-z][a-z0-9_]*$/, "Expected snake_case");

/**
 * Apps, workflows and blocks: they name folders, files and classes, never what an expression
 * reads. A final dash would stay in the name of a class, which would not compile.
 */
export const slug = z.string().regex(/^[a-z](?:[a-z0-9-]*[a-z0-9])?$/, "Expected kebab-case");

export const eventName = z
  .string()
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/, "Expected words separated by dots");

/**
 * Where a document is filed: `orders`, `shop/orders`. It becomes a folder of the generated code.
 * Without one, the document is at the root.
 */
export const modulePath = z
  .string()
  .regex(
    /^[a-z](?:[a-z0-9-]*[a-z0-9])?(\/[a-z](?:[a-z0-9-]*[a-z0-9])?)*$/,
    "Expected names in kebab-case separated by /",
  );

/** How many times a document has been published. */
export const version = z.int().min(1);

/** The methods of an HTTP trigger, and of a request a step sends. */
export const httpMethod = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]);
export type HttpMethod = z.infer<typeof httpMethod>;

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const optional = { optional: z.boolean().optional() };
/** A default of the field's own type, or null for a field that may be empty. */
const defaultOf = <Schema extends z.ZodType>(schema: Schema) => ({
  default: schema.nullable().optional(),
});
const columnOnly = { references: identifier.optional(), unique: z.boolean().optional() };
const bounds = { min: z.number().optional(), max: z.number().optional() };

/** One vocabulary for inputs, payloads and columns, from which the generator derives the rest. */
function fieldVariants<Extra extends z.ZodRawShape>(extra: Extra) {
  return z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("uuid"), ...optional, ...defaultOf(z.uuid()), ...extra }),
    z.strictObject({
      type: z.literal("string"),
      ...bounds,
      ...optional,
      ...defaultOf(z.string()),
      ...extra,
    }),
    z.strictObject({
      type: z.literal("int"),
      ...bounds,
      ...optional,
      ...defaultOf(z.int()),
      ...extra,
    }),
    z.strictObject({
      type: z.literal("number"),
      ...bounds,
      ...optional,
      ...defaultOf(z.number()),
      ...extra,
    }),
    z.strictObject({
      type: z.literal("boolean"),
      ...optional,
      ...defaultOf(z.boolean()),
      ...extra,
    }),
    // What the generated code parses, and gives to `new Date`.
    z.strictObject({
      type: z.literal("datetime"),
      ...optional,
      ...defaultOf(z.iso.datetime()),
      ...extra,
    }),
    z.strictObject({ type: z.literal("json"), ...optional, ...defaultOf(scalar), ...extra }),
    z.strictObject({
      type: z.literal("enum"),
      values: z.array(z.string()).min(1),
      ...optional,
      ...defaultOf(z.string()),
      ...extra,
    }),
  ]);
}

/** An enum defaults to one of its values. Only enums have values. */
function defaultInValues(field: { values?: string[]; default?: unknown }) {
  return !field.values || typeof field.default !== "string" || field.values.includes(field.default);
}

/**
 * Zod gives a default as it is, without checking it: the default must fit the bounds itself. A
 * string counts its length. Only strings and numbers have bounds.
 */
function defaultInBounds(field: { min?: number; max?: number; default?: unknown }) {
  const size = typeof field.default === "string" ? field.default.length : field.default;
  return typeof size !== "number" || ((field.min ?? size) <= size && size <= (field.max ?? size));
}

/** No value would fit bounds the wrong way round: the generated route would refuse them all. */
function boundsInOrder(field: { type: string; min?: number; max?: number }) {
  return field.min === undefined || field.max === undefined || field.min <= field.max;
}

/** What the checks above read of a field. */
interface Checkable {
  type: string;
  values?: string[];
  min?: number;
  max?: number;
  default?: unknown;
}

/** The checks every field and column passes, in this order. */
function checked<Schema extends z.ZodType<Checkable>>(schema: Schema) {
  return schema
    .refine(boundsInOrder, { path: ["max"], error: "Expected a max at least min" })
    .refine(defaultInValues, { path: ["default"], error: "Expected one of the values" })
    .refine(defaultInBounds, {
      path: ["default"],
      error: "Expected a default between min and max",
    });
}

export const fieldSchema = checked(fieldVariants({}));
export const columnSchema = checked(fieldVariants(columnOnly)).refine(
  (column) => column.default !== null || column.optional === true,
  {
    path: ["default"],
    error: "Only an optional column defaults to null",
  },
);

/** Inputs and payloads. */
export const fieldsSchema = z.record(identifier, fieldSchema);

export type Field = z.infer<typeof fieldSchema>;
export type Column = z.infer<typeof columnSchema>;
export type Fields = z.infer<typeof fieldsSchema>;
