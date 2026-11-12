import type { EventDefinition, WorkflowDefinition, WorkflowTrigger } from "@repo/workflow";

import type { WorkflowDescription, WorkflowRoute } from "#src/workflows/workflow.decorator";

/**
 * Which app of the project this is, as its definition says: `src/identity.ts`, which the
 * generator writes.
 */
export interface Identity {
  /** Its id in the definition: `apps/<id>.json`. */
  id: string;
  /** The port of its definition. The process listens on PORT, which may differ. */
  port: number;
  /** The modules it serves; the main app serves the root, and every module no app lists. */
  serves: { root: boolean; modules: readonly string[] };
}

/**
 * What starts a version, in a shape a client writes in words: the route of an HTTP trigger, the
 * event of an event trigger, the type alone otherwise.
 */
export type DescribedTrigger =
  | { type: "http"; method?: string; path?: string }
  | { type: "event"; event: string }
  | { type: string };

function triggerOf(trigger: WorkflowTrigger, route: WorkflowRoute | undefined): DescribedTrigger {
  if (trigger.type === "event") {
    return { type: "event", event: trigger.event };
  }
  if (trigger.type === "http" && route) {
    return { type: "http", method: route.method, path: route.path };
  }
  return { type: trigger.type };
}

/** By code point: the same order on every machine, whatever its locale. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Each name once, in order: the same emission may sit in two branches. */
const names = (list: readonly string[] | undefined) => [...new Set(list ?? [])].toSorted(byText);

/**
 * The app as its admin API describes it: which app of the project it is, the workflows it runs and
 * the versions it keeps for their runs, what starts them, what they emit and wait for, and the
 * events it knows. Names, labels, documentation, methods and paths: never a schema, an input or a
 * value.
 */
export function describeApp(
  identity: Identity,
  catalog: {
    descriptions: ReadonlyMap<WorkflowDefinition, WorkflowDescription>;
    events: readonly EventDefinition[];
  },
) {
  const versionsOf = Map.groupBy(catalog.descriptions.keys(), (definition) => definition.slug);
  const workflows = [...versionsOf.entries()].map(([slug, definitions]) => {
    const versions = definitions.toSorted((a, b) => a.version - b.version);
    // The current version is the last one: the others are kept for the runs under way.
    const current = versions.at(-1)!;
    return {
      slug,
      name: current.name,
      version: current.version,
      /** Its documentation, as its current version gives it. */
      description: catalog.descriptions.get(current)?.description ?? null,
      /** The module it is filed in; none at the root. */
      module: catalog.descriptions.get(current)?.module ?? null,
      /** Run in the request that triggers it: it keeps no run. */
      inRequest: current.trigger.type === "http",
      versions: versions.map((definition) => {
        const description = catalog.descriptions.get(definition) ?? {};
        return {
          version: definition.version,
          trigger: triggerOf(definition.trigger, description.route),
          emits: names(description.emits),
          waits: names(description.waits),
        };
      }),
    };
  });
  return {
    id: identity.id,
    port: identity.port,
    serves: { root: identity.serves.root, modules: [...identity.serves.modules] },
    workflows: workflows.toSorted((a, b) => byText(a.slug, b.slug)),
    events: catalog.events
      .map((event) => ({ name: event.name, label: event.description ?? null }))
      .toSorted((a, b) => byText(a.name, b.name)),
  };
}

export type AppDescription = ReturnType<typeof describeApp>;
