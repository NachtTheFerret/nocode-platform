import { z } from "zod";

/** A value picked in the editor: `order.id`, `input.quantity`. */
export interface Ref {
  ref: string;
}

/** TypeScript, injected as it is in the generated code: the typecheck of the project checks it. */
export interface Expr {
  expr: string;
}

/** What a setting of a step holds: a literal, a reference or an expression, at any depth. */
export type Value =
  | string
  | number
  | boolean
  | null
  | Ref
  | Expr
  | Value[]
  | { [key: string]: Value };

const refSchema = z.strictObject({
  ref: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-zA-Z0-9_]+)*$/, "Expected a path such as order.id"),
});

const exprSchema = z.strictObject({ expr: z.string().min(1) });

// Zod reports the issues of an option only when it is the one option not aborted. On a text
// `ref` or `expr` the record aborts, so that the ref or expr option says what is wrong, and
// where; on any other (`{ ref: 1 }`) the record is that option, and says it here.
export const valueSchema: z.ZodType<Value> = z.lazy(() =>
  z.union([
    refSchema,
    exprSchema,
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(valueSchema),
    // A malformed reference must be refused, not read as a literal object.
    z
      .record(z.string(), valueSchema)
      .refine((object) => typeof object.ref !== "string" && typeof object.expr !== "string", {
        error: "Malformed ref or expr",
        abort: true,
      })
      .refine((object) => !("ref" in object) && !("expr" in object), "Malformed ref or expr"),
  ]),
);

/** Visits every reference in a value, however deep. Expressions are left to `tsc`. */
export function visitRefs(value: unknown, visit: (path: string) => void) {
  if (Array.isArray(value)) {
    value.forEach((item) => visitRefs(item, visit));
  } else if (value !== null && typeof value === "object") {
    if ("ref" in value) {
      visit((value as Ref).ref);
    } else if (!("expr" in value)) {
      Object.values(value).forEach((item) => visitRefs(item, visit));
    }
  }
}
