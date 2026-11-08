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

/** The workflows and the events of the code, as the engine looks them up. */
export function createRegistry(
  workflows: readonly WorkflowDefinition[],
  events: readonly EventDefinition[],
) {
  const byKey = new Map(
    workflows.map((workflow) => [`${workflow.slug}@${workflow.version}`, workflow]),
  );
  const eventsByName = new Map(events.map((event) => [event.name, event]));
  return {
    workflow: (slug: string, version: number) => byKey.get(`${slug}@${version}`),
    /** The version that gets the new runs. */
    latest(slug: string) {
      const versions = workflows.filter((workflow) => workflow.slug === slug);
      const latest = versions.toSorted((a, b) => b.version - a.version)[0];
      if (!latest) {
        throw new Error(`Unknown workflow: ${slug}`);
      }
      return latest;
    },
    /** An emission is checked against the schema of its event before it is recorded. */
    parsePayload(event: string, payload: unknown): unknown {
      const definition = eventsByName.get(event);
      if (!definition) {
        throw new Error(`Unknown event: ${event}`);
      }
      return definition.schema.parse(payload);
    },
  };
}

export type Registry = ReturnType<typeof createRegistry>;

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
