import type { z } from "zod";

import { decode, encode, type Json } from "./codec";
import type { WorkflowContext } from "./context";

export type EventSource = "table" | "http" | "discord" | "custom";

export interface EventDefinition<Schema extends z.ZodType = z.ZodType> {
  name: string;
  source: EventSource;
  schema: Schema;
  description?: string;
}

export function defineEvent<Schema extends z.ZodType>(
  name: string,
  schema: Schema,
  options: { source?: EventSource; description?: string } = {},
): EventDefinition<Schema> {
  return { name, schema, source: options.source ?? "custom", description: options.description };
}

export type WorkflowTrigger =
  | { type: "event"; event: string }
  | { type: "http" | "cron" | "table" | "discord" };

export interface WorkflowDefinition<Output = unknown> {
  slug: string;
  name: string;
  version: number;
  trigger: WorkflowTrigger;
  /**
   * The copy of the definition kept with the version. The version number comes from the code: the
   * hash of this copy is only stored, for the versioning tooling to come.
   */
  definition: unknown;
  input: z.ZodType;
  /** Whether the undos of its steps run when the run fails. */
  rollbackOnFailure: boolean;
  /**
   * Its runs go one at a time: the next starts once the one before is over, its sleeps and its
   * waits included. `true`: whatever the input; the path of a field of the input (`"equipmentId"`,
   * `"order.id"`): those with the same value there. Together by default.
   */
  oneAtATime?: boolean | string | undefined;
  run: (ctx: WorkflowContext, input: never) => Promise<Output>;
}

export function defineWorkflow<Schema extends z.ZodType, Output>(workflow: {
  slug: string;
  name?: string;
  version?: number;
  trigger: WorkflowTrigger;
  definition?: unknown;
  input: Schema;
  /** True by default. */
  rollbackOnFailure?: boolean;
  oneAtATime?: boolean | string | undefined;
  run: (ctx: WorkflowContext, input: z.output<Schema>) => Promise<Output>;
}): WorkflowDefinition<Output> {
  return {
    ...workflow,
    name: workflow.name ?? workflow.slug,
    version: workflow.version ?? 1,
    definition: workflow.definition ?? {},
    rollbackOnFailure: workflow.rollbackOnFailure ?? true,
  };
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
  function requireEvent(name: string): EventDefinition {
    const definition = eventsByName.get(name);
    if (!definition) {
      throw new Error(`Unknown event: ${name}`);
    }
    return definition;
  }
  // Checked here, not by sync: another app may already have put the event in the database.
  for (const workflow of workflows) {
    if (workflow.trigger.type === "event") {
      requireEvent(workflow.trigger.event);
    }
  }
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
    requireEvent,
    /**
     * What an emission records, checked against the schema of its event. A run it triggers
     * parses it again, so the schema must give back its own output: a transform that changes
     * the value again would fail, or silently change, every one of those runs.
     */
    encodePayload(name: string, payload: unknown): Json {
      const definition = requireEvent(name);
      const encoded = encode(definition.schema.parse(payload));
      const again = encode(definition.schema.parse(decode(encoded)));
      if (JSON.stringify(again) !== JSON.stringify(encoded)) {
        throw new Error(`The schema of ${name} changes its own output`);
      }
      return encoded;
    },
  };
}

export type Registry = ReturnType<typeof createRegistry>;
