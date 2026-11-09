import {
  blockSchema,
  type Documents,
  type Event,
  eventSchema,
  type Issue,
  type Table,
  tableSchema,
  validateDefinition,
  type Workflow,
  workflowSchema,
} from "@repo/definition";

import {
  appModuleSource,
  definitionsSource,
  type Import,
  moduleSource,
  schemaSource,
} from "./assembly";
import { compareEvents, compareWorkflows } from "./compare";
import { type Catalog, controllerSource, eventsSource } from "./controller";
import { tableSource } from "./fields";
import {
  APP_MODULE,
  blockImport,
  DEFINITIONS,
  moduleFile,
  parentOf,
  placeOf,
  refusePlaces,
  RUNTIME,
  SCHEMA,
  TABLES,
  workflowFile,
} from "./layout";
import { camelCase, eventVariable, workflowFile as fileName, workflowVariable } from "./names";
import { RUNTIME_SOURCE } from "./runtime";
import { type CodePaths, workflowSource } from "./workflow";

export interface GeneratedFile {
  /** From the root of the project, with `/`. */
  path: string;
  content: string;
}

interface KeptVersion {
  version: number;
  definition: Workflow;
}

/** What was generated last: the point of comparison of the next generation. */
export interface Versions {
  workflows: Record<string, KeptVersion & { kept: KeptVersion[] }>;
  events: Record<string, Event>;
}

export interface Generation {
  files: GeneratedFile[];
  versions: Versions;
}

/** A definition that cannot be generated. */
export class DefinitionError extends Error {
  readonly issues: Issue[];

  constructor(issues: Issue[]) {
    super(issues.map((i) => `${i.document} ${i.path}: ${i.message}`).join("\n"));
    this.name = "DefinitionError";
    this.issues = issues;
  }
}

const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

/** Two ids that give one variable would overwrite each other. */
function refuseSameVariable(ids: string[], folder: string): Issue[] {
  const seen = new Map<string, string>();
  const issues: Issue[] = [];
  for (const id of ids) {
    const variable = camelCase(id);
    const other = seen.get(variable);
    if (other) {
      issues.push({
        document: `${folder}/${id}`,
        path: "id",
        code: "same_variable",
        message: `${id} and ${other} would have the same name in the code`,
      });
    }
    seen.set(variable, id);
  }
  return issues;
}

/** Groups by module path; the root is the empty string. */
function byModule<T extends { module?: string | undefined }>(items: T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = item.module ?? "";
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

/**
 * Turns a definition into the files of a project, filed by module. `previous` is what the last
 * generation left: a version a run may still be replaying is kept next to the new one.
 */
export function generate(
  documents: Documents,
  previous: Versions = { workflows: {}, events: {} },
): Generation {
  const invalid = validateDefinition(documents);
  if (invalid.length > 0) {
    throw new DefinitionError(invalid);
  }
  const tables: Table[] = documents.tables.map((d) => tableSchema.parse(d)).toSorted(byId);
  const events: Event[] = documents.events.map((d) => eventSchema.parse(d)).toSorted(byId);
  const workflows: Workflow[] = documents.workflows
    .map((d) => workflowSchema.parse(d))
    .toSorted(byId);
  const blocks = documents.blocks.map((d) => blockSchema.parse(d)).toSorted(byId);

  const refused = [
    ...refuseSameVariable(
      tables.map((t) => t.id),
      "data",
    ),
    ...refuseSameVariable(
      events.map((e) => e.id),
      "events",
    ),
    ...refuseSameVariable(
      workflows.map((w) => w.id),
      "workflows",
    ),
    ...refuseSameVariable(
      blocks.map((b) => b.id),
      "blocks",
    ),
    ...refusePlaces([
      { folder: "events", items: events },
      { folder: "workflows", items: workflows },
      { folder: "blocks", items: blocks },
    ]),
  ];
  for (const event of events) {
    const before = previous.events[event.id];
    for (const change of before ? compareEvents(before, event) : []) {
      refused.push({
        document: `events/${event.id}`,
        path: change.path,
        code: "breaking_event",
        message: change.reason,
      });
    }
  }
  if (refused.length > 0) {
    throw new DefinitionError(refused);
  }

  const catalog: Catalog = {
    tables: new Map(tables.map((t) => [t.id, t])),
    events: new Map(events.map((e) => [e.id, e])),
    blocks: new Map(blocks.map((b) => [b.id, b])),
  };
  const eventImport = (id: string): Import => ({
    name: eventVariable(id),
    from: moduleFile(placeOf(catalog.events.get(id)?.module), "events").alias,
  });
  const paths: CodePaths = {
    event: (id) => eventImport(id).from,
    block: (id) => blockImport(placeOf(catalog.blocks.get(id)?.module), id),
  };

  const files: GeneratedFile[] = [
    ...tables.map((table) => ({ path: `${TABLES}/${table.id}.ts`, content: tableSource(table) })),
    { path: SCHEMA, content: schemaSource(tables.map((table) => table.id)) },
    { path: RUNTIME, content: RUNTIME_SOURCE },
  ];
  for (const [module, list] of byModule(events)) {
    files.push({
      path: moduleFile(placeOf(module || undefined), "events").path,
      content: eventsSource(list),
    });
  }

  const versions: Versions = {
    workflows: {},
    events: Object.fromEntries(events.map((event) => [event.id, event])),
  };
  /** The durable workflows the engine must know. */
  const durable: Import[] = [];

  function addWorkflow(workflow: Workflow, version: number, kept?: number) {
    const file = workflowFile(placeOf(workflow.module), fileName(workflow.id, kept));
    files.push({ path: file.path, content: workflowSource(workflow, version, paths, kept) });
    if (workflow.trigger.type !== "http") {
      durable.push({ name: workflowVariable(workflow.id, kept), from: file.alias });
    }
  }

  for (const workflow of workflows) {
    const last = previous.workflows[workflow.id];
    const breaking = last ? compareWorkflows(last.definition, workflow).length > 0 : false;
    const kept =
      last && breaking
        ? [...last.kept, { version: last.version, definition: last.definition }]
        : (last?.kept ?? []);
    const version = last ? last.version + (breaking ? 1 : 0) : 1;
    versions.workflows[workflow.id] = { version, definition: workflow, kept };
    addWorkflow(workflow, version);
    for (const old of kept) {
      addWorkflow(old.definition, old.version, old.version);
    }
  }

  // A module has a Nest module when it has routes, itself or in a module under it.
  const routes = byModule(workflows.filter((workflow) => workflow.trigger.type === "http"));
  const withModule = new Set<string>();
  for (const module of routes.keys()) {
    for (let path: string | undefined = module || undefined; path; path = parentOf(path)) {
      withModule.add(path);
    }
  }
  const controllers = new Map<string, Import>();
  for (const [module, list] of routes) {
    const place = placeOf(module || undefined);
    files.push({
      path: moduleFile(place, "controller").path,
      content: controllerSource(place, list, catalog),
    });
    controllers.set(module, {
      name: `${place.className}Controller`,
      from: moduleFile(place, "controller").alias,
    });
  }
  const moduleImport = (path: string): Import => {
    const place = placeOf(path);
    return { name: `${place.className}Module`, from: moduleFile(place, "module").alias };
  };
  const sorted = [...withModule].toSorted();
  for (const path of sorted) {
    const children = sorted.filter((other) => parentOf(other) === path).map(moduleImport);
    files.push({
      path: moduleFile(placeOf(path), "module").path,
      content: moduleSource(placeOf(path).className, controllers.get(path), children),
    });
  }

  files.push(
    {
      path: APP_MODULE,
      content: appModuleSource(
        controllers.get(""),
        sorted.filter((path) => parentOf(path) === undefined).map(moduleImport),
      ),
    },
    {
      path: DEFINITIONS,
      content: definitionsSource(
        durable,
        events.map((event) => eventImport(event.id)),
      ),
    },
  );
  return { files, versions };
}
