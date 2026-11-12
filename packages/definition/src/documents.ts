import { z } from "zod";

import {
  columnSchema,
  eventName,
  fieldsSchema,
  identifier,
  modulePath,
  slug,
  version,
} from "./fields";
import { stepsSchema } from "./steps";
import { valueSchema } from "./values";

const label = z.string().optional();
const module = modulePath.optional();

/** `project.json`. `format_version` is the shape of these documents; `version`, their publications. */
export const projectSchema = z.strictObject({
  format_version: z.literal(1),
  version,
  name: z.string().min(1),
});

/** Where an app listens when its document gives no port. */
export const DEFAULT_PORT = 3000;

/**
 * `apps/<id>.json`: an application of the project, an API for now. It serves the modules it
 * lists, with their sub-modules, unless another app lists one of those. The app that lists none
 * is the main one: it serves the root, and every module no app lists. With one app, nothing to
 * list.
 */
export const appSchema = z.strictObject({
  id: slug,
  version,
  label,
  type: z.literal("api"),
  modules: z.array(modulePath).min(1).optional(),
  port: z.int().min(1024).max(65_535).optional(),
});

/** `data/<id>.json`. An `id` and a `created_at` are added to every table. */
export const tableSchema = z.strictObject({
  id: identifier,
  version,
  label,
  module,
  columns: z.record(identifier, columnSchema),
});

/** `events/<id>.json`. */
export const eventSchema = z.strictObject({
  id: eventName,
  version,
  label,
  module,
  payload: fieldsSchema,
});

const triggerSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("http"),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    // Whole segments, each a literal or a :parameter. Express throws on much else (`?`, `+`, `(`,
    // a lone `:`), and the generated API would then not start.
    path: z
      .string()
      .regex(/^\/((?:[\w.~-]+|:[a-z][a-z0-9_]*)(?:\/|$))*$/, "Expected a path such as /orders/:id"),
  }),
  z.strictObject({ type: z.literal("event"), event: eventName }),
]);

/** The most a documentation holds: pages of it, not a book. */
export const MAX_DESCRIPTION = 20_000;

/** `workflows/<id>.json`. An HTTP trigger runs it in the request; any other, durably. */
export const workflowSchema = z.strictObject({
  id: slug,
  version,
  label,
  /**
   * Its documentation, in Markdown: what it is for, how to call it. The console shows it on the
   * page of the workflow and of its route; the OpenAPI of the API gives it to its route.
   */
  description: z.string().max(MAX_DESCRIPTION).optional(),
  module,
  trigger: triggerSchema,
  input: fieldsSchema.optional(),
  rollback_on_failure: z.boolean().optional(),
  steps: stepsSchema,
  response: valueSchema.optional(),
});

const jsonSchemaObject = z.looseObject({
  type: z.literal("object"),
  properties: z.record(z.string(), z.unknown()),
  required: z.array(z.string()).optional(),
});

/** `blocks/<id>.json`: generated from the code of a custom block, never written by hand. */
export const blockSchema = z.strictObject({
  id: slug,
  version,
  label,
  module,
  input: jsonSchemaObject,
  output: jsonSchemaObject,
});

export type Project = z.infer<typeof projectSchema>;
export type App = z.infer<typeof appSchema>;
export type Table = z.infer<typeof tableSchema>;
export type Event = z.infer<typeof eventSchema>;
export type Workflow = z.infer<typeof workflowSchema>;
export type Block = z.infer<typeof blockSchema>;
