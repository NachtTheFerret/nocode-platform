import { z } from "zod";

/**
 * Tables, columns, steps and fields: names that end up as they are in the generated code, and in
 * the expressions.
 */
export const identifier = z.string().regex(/^[a-z][a-z0-9_]*$/, "Expected snake_case");

/** Workflows and blocks: they only name files and routes. */
export const slug = z.string().regex(/^[a-z][a-z0-9-]*$/, "Expected kebab-case");

export const eventName = z
  .string()
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/, "Expected words separated by dots");

/**
 * Where a document is filed: `orders`, `shop/orders`. It becomes a folder of the generated code.
 * Without one, the document is at the root.
 */
export const modulePath = z
  .string()
  .regex(/^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)*$/, "Expected names in kebab-case separated by /");

/** How many times a document has been published. */
export const version = z.int().min(1);

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const common = { optional: z.boolean().optional(), default: scalar.optional() };
const columnOnly = { references: identifier.optional(), unique: z.boolean().optional() };
const bounds = { min: z.number().optional(), max: z.number().optional() };

/** One vocabulary for inputs, payloads and columns, from which the generator derives the rest. */
function fieldVariants<Extra extends z.ZodRawShape>(extra: Extra) {
  return z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("uuid"), ...common, ...extra }),
    z.strictObject({ type: z.literal("string"), ...bounds, ...common, ...extra }),
    z.strictObject({ type: z.literal("int"), ...bounds, ...common, ...extra }),
    z.strictObject({ type: z.literal("number"), ...bounds, ...common, ...extra }),
    z.strictObject({ type: z.literal("boolean"), ...common, ...extra }),
    z.strictObject({ type: z.literal("datetime"), ...common, ...extra }),
    z.strictObject({ type: z.literal("json"), ...common, ...extra }),
    z.strictObject({
      type: z.literal("enum"),
      values: z.array(z.string()).min(1),
      ...common,
      ...extra,
    }),
  ]);
}

export const fieldSchema = fieldVariants({});
export const columnSchema = fieldVariants(columnOnly);

/** Inputs and payloads. */
export const fieldsSchema = z.record(identifier, fieldSchema);

export type Field = z.infer<typeof fieldSchema>;
export type Column = z.infer<typeof columnSchema>;
export type Fields = z.infer<typeof fieldsSchema>;
