import type {
  AdminWorkflows,
  Application,
  Environment,
  EnvironmentHealth,
  EnvironmentPlan,
} from "#src/api/generated/api.schemas";
import { lastUpOf } from "#src/lib/environment";
import { currentVersionOf, triggerText } from "#src/lib/workflow-rows";

/** A workflow, a row of the box of its application. Its key is what `?sel` names it by. */
export interface FluxRow {
  key: string;
  slug: string;
  name: string;
  application: Application;
  trigger: string;
  /** The event that starts it, when one does. */
  listens: string | undefined;
  /** Started over HTTP: its application starts a chain. */
  http: boolean;
  emits: string[];
  waits: string[];
  inRequest: boolean;
  failed: number;
  lastFailedAt: string | null | undefined;
  late: boolean;
  disabled: boolean;
}

/** A box of the Flux: an API and its workflows, a web app, or the database. */
export interface FluxBox {
  key: string;
  kind: "api" | "web" | "database";
  application: Application | undefined;
  url: string | undefined;
  rows: FluxRow[];
  /** Its description was read (now or earlier): its rows are known. */
  described: boolean;
}

/** An event: what emits it, what it starts, what waits for it. */
export interface FluxEvent {
  name: string;
  label: string | null;
  emitters: FluxRow[];
  listeners: FluxRow[];
  waiters: FluxRow[];
}

export interface FluxGraph {
  boxes: FluxBox[];
  events: FluxEvent[];
  rows: Map<string, FluxRow>;
}

/** The key of a workflow, of an application, of an event, of the database, in `?sel`. */
export const rowKey = (application: Application, slug: string) => `wf:${application.slug}/${slug}`;
export const boxKey = (application: Application) => `app:${application.slug}`;
export const eventKey = (name: string) => `event:${name}`;
export const DATABASE = "db";

/**
 * The key a box is kept by in the layout of the project: its application's id, which a new slug
 * does not change, or the database.
 */
export const keptKey = (box: FluxBox) =>
  box.application ? `app:${box.application.id}` : "database";

/**
 * The graph of an environment, from what each API describes of itself: a box per application
 * deployed there (in the order declared) with a row per workflow it claims (the current version
 * only), the database its APIs share, and the events between the rows. An event is drawn when
 * something emits it or listens to it, even one no application declares.
 */
export function fluxGraph({
  applications,
  environment,
  plan,
  workflows,
  health,
}: {
  applications: Application[];
  environment: Environment;
  plan: EnvironmentPlan | undefined;
  workflows: AdminWorkflows | undefined;
  health: EnvironmentHealth | undefined;
}): FluxGraph {
  const read = new Map((workflows?.workflows ?? []).map((item) => [item.slug, item]));
  const up = lastUpOf(health);
  const late = new Set((up?.overdue?.workflows ?? []).map((item) => item.slug));
  const claimed = new Set<string>();
  const rows = new Map<string, FluxRow>();
  const labels = new Map<string, string | null>();
  const boxes: FluxBox[] = [];
  const deployed = applications.filter((application) =>
    environment.deployments.some((deployment) => deployment.applicationId === application.id),
  );
  for (const application of deployed) {
    const url = environment.deployments.find(
      (deployment) => deployment.applicationId === application.id,
    )?.url;
    if (application.type === "web") {
      boxes.push({
        key: boxKey(application),
        kind: "web",
        application,
        url,
        rows: [],
        described: false,
      });
      continue;
    }
    const item = plan?.applications.find((candidate) => candidate.applicationId === application.id);
    const described = item?.plan ?? null;
    for (const event of described?.events ?? []) {
      labels.set(event.name, event.label);
    }
    const own: FluxRow[] = [];
    for (const workflow of described?.workflows ?? []) {
      if (claimed.has(workflow.slug)) {
        continue;
      }
      claimed.add(workflow.slug);
      const current = currentVersionOf(workflow);
      const facts = read.get(workflow.slug);
      const row: FluxRow = {
        key: rowKey(application, workflow.slug),
        slug: workflow.slug,
        name: workflow.name,
        application,
        trigger: triggerText(current?.trigger),
        listens: current?.trigger.type === "event" ? current.trigger.event : undefined,
        http: current?.trigger.type === "http",
        emits: current?.emits ?? [],
        waits: current?.waits ?? [],
        inRequest: workflow.inRequest,
        failed: facts?.recent?.failed ?? 0,
        lastFailedAt: facts?.lastFailedAt,
        late: late.has(workflow.slug),
        disabled: facts ? !facts.enabled : false,
      };
      own.push(row);
      rows.set(row.key, row);
    }
    boxes.push({
      key: boxKey(application),
      kind: "api",
      application,
      url,
      rows: own,
      described: described !== null,
    });
  }
  if (deployed.some((application) => application.type === "api")) {
    boxes.push({
      key: DATABASE,
      kind: "database",
      application: undefined,
      url: undefined,
      rows: [],
      described: true,
    });
  }

  const events = new Map<string, FluxEvent>();
  const eventOf = (name: string) => {
    let event = events.get(name);
    if (!event) {
      event = { name, label: labels.get(name) ?? null, emitters: [], listeners: [], waiters: [] };
      events.set(name, event);
    }
    return event;
  };
  for (const row of rows.values()) {
    for (const name of row.emits) {
      eventOf(name).emitters.push(row);
    }
    if (row.listens) {
      eventOf(row.listens).listeners.push(row);
    }
    for (const name of row.waits) {
      eventOf(name).waiters.push(row);
    }
  }
  return {
    boxes,
    events: [...events.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    rows,
  };
}

/**
 * Every event of an environment, by name: those of the graph, and those an API declares that
 * nothing emits or waits for yet, which the Flux leaves out but a list of the events must show.
 */
export function eventsOf(graph: FluxGraph, plan: EnvironmentPlan | undefined): FluxEvent[] {
  const events = new Map(graph.events.map((event) => [event.name, event]));
  for (const item of plan?.applications ?? []) {
    for (const event of item.plan?.events ?? []) {
      if (!events.has(event.name)) {
        events.set(event.name, {
          name: event.name,
          label: event.label,
          emitters: [],
          listeners: [],
          waiters: [],
        });
      }
    }
  }
  return [...events.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

/** What `?sel` names, as it is in the graph. */
export type FluxChoice =
  | { kind: "workflow"; key: string; row: FluxRow }
  | { kind: "application"; key: string; box: FluxBox; application: Application }
  | { kind: "database"; key: string; box: FluxBox }
  | { kind: "event"; key: string; event: FluxEvent };

/**
 * What a key of `?sel` names in the graph: a workflow, an application, the database, an event; or
 * nothing, for no key or one no longer there (a workflow removed, an old link).
 */
export function choiceOf(graph: FluxGraph, key: string | undefined): FluxChoice | undefined {
  if (!key) {
    return undefined;
  }
  if (key.startsWith("wf:")) {
    const row = graph.rows.get(key);
    return row ? { kind: "workflow", key, row } : undefined;
  }
  if (key.startsWith("event:")) {
    const event = graph.events.find((candidate) => eventKey(candidate.name) === key);
    return event ? { kind: "event", key, event } : undefined;
  }
  const box = graph.boxes.find((candidate) => candidate.key === key);
  if (box?.kind === "database") {
    return { kind: "database", key, box };
  }
  return box?.application
    ? { kind: "application", key, box, application: box.application }
    : undefined;
}

/** What a choice lights: its rows, its boxes, its events. */
export interface Related {
  rows: Set<string>;
  boxes: Set<string>;
  events: Set<string>;
}

/**
 * What is linked to the choice: a workflow, the events it listens to, emits and waits for, and
 * the workflows at their other ends; an application, its workflows and theirs; an event, its ends;
 * the database, the APIs that use it. Nothing, with no choice: nothing is dimmed then.
 */
export function relatedTo(graph: FluxGraph, choice: FluxChoice | undefined): Related | undefined {
  if (!choice) {
    return undefined;
  }
  const related: Related = { rows: new Set(), boxes: new Set(), events: new Set() };
  const take = (row: FluxRow) => {
    related.rows.add(row.key);
    related.boxes.add(boxKey(row.application));
  };
  const around = (row: FluxRow) => {
    take(row);
    for (const name of [...row.emits, ...(row.listens ? [row.listens] : []), ...row.waits]) {
      const event = graph.events.find((candidate) => candidate.name === name);
      if (event) {
        related.events.add(event.name);
        for (const other of [...event.emitters, ...event.listeners, ...event.waiters]) {
          take(other);
        }
      }
    }
  };
  switch (choice.kind) {
    case "database":
      related.boxes.add(choice.key);
      for (const box of graph.boxes) {
        if (box.kind === "api") {
          related.boxes.add(box.key);
        }
      }
      break;
    case "workflow":
      around(choice.row);
      break;
    case "application":
      related.boxes.add(choice.key);
      for (const row of choice.box.rows) {
        around(row);
      }
      break;
    case "event":
      related.events.add(choice.event.name);
      for (const row of [
        ...choice.event.emitters,
        ...choice.event.listeners,
        ...choice.event.waiters,
      ]) {
        take(row);
      }
      break;
  }
  return related;
}
