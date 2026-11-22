import { z } from "zod";

import { branchNameSchema } from "./repository";

// The element index of a branch, as the API gives it: what @repo/element-index reads in the code,
// without the outline of each workflow, which the console reads again from the file it opens.

const locationSchema = z.object({
  from: z.int(),
  to: z.int(),
  /** From 1. */
  line: z.int(),
  endLine: z.int(),
});

const triggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("http"), method: z.string().optional(), path: z.string().optional() }),
  z.object({ type: z.literal("event"), event: z.string().optional() }),
  z.object({ type: z.literal("manual") }),
  z.object({ type: z.literal("unknown") }),
]);

const common = {
  path: z.string(),
  at: locationSchema,
  /** The class, or the constant, that declares it. */
  declaredAs: z.string().optional(),
};

export const indexedElementSchema = z.discriminatedUnion("kind", [
  z.object({
    ...common,
    kind: z.literal("workflow"),
    slug: z.string().optional(),
    name: z.string().optional(),
    version: z.int(),
    trigger: triggerSchema,
    description: z.string().optional(),
    /** What its code emits and waits for. */
    emits: z.array(z.string()),
    waits: z.array(z.string()),
  }),
  z.object({
    ...common,
    kind: z.literal("function"),
    slug: z.string().optional(),
    name: z.string().optional(),
  }),
  z.object({
    ...common,
    kind: z.literal("event"),
    name: z.string().optional(),
    description: z.string().optional(),
    fields: z.array(z.string()),
  }),
  z.object({
    ...common,
    kind: z.literal("table"),
    name: z.string().optional(),
    columns: z.array(z.object({ name: z.string(), type: z.string(), at: locationSchema })),
  }),
]);

export const indexProblemSchema = z.object({
  severity: z.enum(["error", "warning"]),
  /** Stable: `duplicate-workflow`, `workflow-in-no-module`… */
  code: z.string(),
  /** In French, for the editor. */
  message: z.string(),
  path: z.string(),
  at: locationSchema.optional(),
});

export const elementIndexQuerySchema = z.object({ branch: branchNameSchema });

export const elementIndexSchema = z.object({
  branch: z.string(),
  /** The commit it was read at. */
  head: z.string(),
  elements: z.array(indexedElementSchema),
  problems: z.array(indexProblemSchema),
  /** Some element files were left out: too many, or too large. */
  truncated: z.boolean(),
});

export type ElementIndex = z.output<typeof elementIndexSchema>;
export type IndexedElementSummary = z.output<typeof indexedElementSchema>;
