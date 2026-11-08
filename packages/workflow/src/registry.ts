import type { z } from "zod";

import type { WorkflowContext } from "./context";

export type EventSource = "table" | "http" | "discord" | "custom";

export interface EventDefinition {
  name: string;
  source: EventSource;
  schema: z.ZodType;
  description?: string;
}

export function defineEvent(
  name: string,
  schema: z.ZodType,
  options: { source?: EventSource; description?: string } = {},
): EventDefinition {
  return { name, schema, source: options.source ?? "custom", description: options.description };
}

export type WorkflowTrigger =
  | { type: "event"; event: string }
  | { type: "http" | "cron" | "table" | "discord" };

export interface WorkflowDefinition {
  slug: string;
  name: string;
  version: number;
  trigger: WorkflowTrigger;
  /** The copy of the definition kept with the version; its hash tells a new version apart. */
  definition: unknown;
  input: z.ZodType;
  run: (ctx: WorkflowContext, input: never) => Promise<unknown>;
}

export function defineWorkflow<Schema extends z.ZodType>(workflow: {
  slug: string;
  name?: string;
  version?: number;
  trigger: WorkflowTrigger;
  definition?: unknown;
  input: Schema;
  run: (ctx: WorkflowContext, input: z.output<Schema>) => Promise<unknown>;
}): WorkflowDefinition {
  return {
    ...workflow,
    name: workflow.name ?? workflow.slug,
    version: workflow.version ?? 1,
    definition: workflow.definition ?? {},
  };
}
