import {
  type App,
  type Catalog,
  type Documents,
  type Event,
  type Issue,
  parseDefinition,
  servingApp,
  type Step,
  type Workflow,
} from "@repo/definition";

import {
  appModuleSource,
  type Import,
  type ModuleParts,
  moduleSource,
  packageFiles,
  schemaSource,
} from "./assembly";
import { compareEvents, compareWorkflows } from "./compare";
import { controllerSource, eventSource } from "./controller";
import { tableSource } from "./fields";
import {
  blockFile,
  eventFile,
  type Folder,
  moduleFile,
  packageFolder,
  packageName,
  parentOf,
  placeOf,
  refuseBaseRoutes,
  refusePackages,
  refusePlaces,
  SCHEMA,
  TABLES,
  workflowFile,
} from "./layout";
import { camelCase, eventVariable, workflowClass, workflowFile as fileName } from "./names";
import { type CodePaths, workflowSource } from "./workflow";

export interface GeneratedFile {
  /** From the root of the project, with `/`. */
  path: string;
  content: string;
}

/** A version of a workflow, and the definition it was generated from. */
interface WorkflowVersion {
  version: number;
  definition: Workflow;
}

/** What was generated last: the point of comparison of the next generation. */
export interface Versions {
  workflows: Record<string, WorkflowVersion & { kept: WorkflowVersion[] }>;
  events: Record<string, Event>;
}

/** What an app of the project gets of the definition. */
export interface GeneratedApp {
  app: App;
  /** The packages of shared modules its code imports: its dependencies. */
  packages: string[];
}

export interface Generation {
  files: GeneratedFile[];
  versions: Versions;
  apps: GeneratedApp[];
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

/** The events, blocks and tables a workflow uses: its trigger, and its steps, however deep. */
function usesOf(workflow: Workflow) {
  const events = new Set<string>();
  const blocks = new Set<string>();
  const tables = new Set<string>();
  if (workflow.trigger.type === "event") {
    events.add(workflow.trigger.event);
  }
  // Steps only: a value may be an object with an `op`.
  const visit = (list: Step[]) => {
    for (const step of list) {
      if (step.op === "emit" || step.op === "wait_for") {
        events.add(step.event);
      }
      if (step.op === "custom") {
        blocks.add(step.block);
      }
      if (step.op === "db.get" || step.op === "db.insert" || step.op === "db.update") {
        tables.add(step.table);
      }
      if ("steps" in step) {
        visit(step.steps);
      }
      if (step.op === "if") {
        visit(step.then);
        visit(step.else ?? []);
      }
      if (step.op === "try") {
        visit(step.catch ?? []);
        visit(step.finally ?? []);
      }
      if ("undo" in step && step.undo) {
        visit(step.undo.steps);
      }
    }
  };
  visit(workflow.steps);
  return { events, blocks, tables };
}

/** One workflow to write: its last version, or one kept for the runs that may replay it. */
interface ToWrite {
  workflow: Workflow;
  version: number;
  kept?: number;
  app: string;
}

/**
 * Turns a definition into the files of a project: an app per folder of `apps/`, filed by module,
 * and what several apps use in packages. `previous` is what the last generation left: a version a
 * run may still be replaying is kept next to the new one.
 */
export function generate(
  documents: Documents,
  previous: Versions = { workflows: {}, events: {} },
): Generation {
  const { issues, definition: parsed } = parseDefinition(documents);
  if (!parsed) {
    throw new DefinitionError(issues);
  }
  const apps = parsed.apps.toSorted(byId);
  const tables = parsed.tables.toSorted(byId);
  const events = parsed.events.toSorted(byId);
  const workflows = parsed.workflows.toSorted(byId);
  const blocks = parsed.blocks.toSorted(byId);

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
    ...refuseBaseRoutes(workflows),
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

  const catalog: Catalog = {
    tables: new Map(tables.map((t) => [t.id, t])),
    events: new Map(events.map((e) => [e.id, e])),
    blocks: new Map(blocks.map((b) => [b.id, b])),
  };
  const appOf = (module: string | undefined) => servingApp(apps, module).id;

  // The versions first: a kept version is code too, which uses events, blocks and tables.
  const versions: Versions = {
    workflows: {},
    events: Object.fromEntries(events.map((event) => [event.id, event])),
  };
  const toWrite: ToWrite[] = [];
  for (const workflow of workflows) {
    const last = previous.workflows[workflow.id];
    const breaking = last ? compareWorkflows(last.definition, workflow).length > 0 : false;
    const kept =
      last && breaking
        ? [...last.kept, { version: last.version, definition: last.definition }]
        : (last?.kept ?? []);
    const version = last ? last.version + (breaking ? 1 : 0) : 1;
    versions.workflows[workflow.id] = { version, definition: workflow, kept };
    // Where the workflow is now: its old versions run in the same app, for the same runs.
    const app = appOf(workflow.module);
    toWrite.push({ workflow, version, app });
    for (const old of kept) {
      toWrite.push({
        workflow: { ...old.definition, module: workflow.module },
        version: old.version,
        kept: old.version,
        app,
      });
      // What it uses must still be in the definition, or its code would not compile: nothing
      // retires a kept version yet.
      const uses = usesOf(old.definition);
      const removed = [
        ...[...uses.events].filter((id) => !catalog.events.has(id)).map((id) => `events/${id}`),
        ...[...uses.blocks].filter((id) => !catalog.blocks.has(id)).map((id) => `blocks/${id}`),
        ...[...uses.tables].filter((id) => !catalog.tables.has(id)).map((id) => `data/${id}`),
      ];
      for (const document of removed) {
        refused.push({
          document,
          path: "id",
          code: "used_by_kept_version",
          message: `Version ${old.version} of ${workflow.id}, kept for the runs under way, still uses it`,
        });
      }
    }
  }
  if (refused.length > 0) {
    throw new DefinitionError(refused);
  }

  // Who uses each event and block: the app of its module, and the apps of the workflows that
  // name it. Used by one app, it lives in it; by several, in the package of its module.
  const users = new Map<string, Set<string>>();
  const use = (key: string, app: string) => users.set(key, (users.get(key) ?? new Set()).add(app));
  /** The apps whose code imports a block: those of the workflows that call it. */
  const callers = new Map<string, Set<string>>();
  for (const event of events) {
    use(`events/${event.id}`, appOf(event.module));
  }
  for (const block of blocks) {
    use(`blocks/${block.id}`, appOf(block.module));
  }
  for (const { workflow, app } of toWrite) {
    const uses = usesOf(workflow);
    uses.events.forEach((id) => use(`events/${id}`, app));
    uses.blocks.forEach((id) => {
      use(`blocks/${id}`, app);
      callers.set(`blocks/${id}`, (callers.get(`blocks/${id}`) ?? new Set()).add(app));
    });
  }
  const isShared = (document: string) => (users.get(document)?.size ?? 0) > 1;
  const folderOf = (document: string, module: string | undefined): Folder =>
    isShared(document) ? packageFolder(module) : placeOf(module, appOf(module));

  const shared = [
    ...events.map((event) => ({ document: `events/${event.id}`, module: event.module })),
    ...blocks.map((block) => ({ document: `blocks/${block.id}`, module: block.module })),
  ].filter(({ document }) => isShared(document));
  const packageRefusals = refusePackages(shared);
  if (packageRefusals.length > 0) {
    throw new DefinitionError(packageRefusals);
  }

  const eventImport = (id: string): Import => ({
    name: eventVariable(id),
    from: eventFile(folderOf(`events/${id}`, catalog.events.get(id)?.module), id).alias,
  });
  const paths: CodePaths = {
    event: (id) => eventImport(id).from,
    block: (id) => blockFile(folderOf(`blocks/${id}`, catalog.blocks.get(id)?.module), id).alias,
  };

  const files: GeneratedFile[] = [
    ...tables.map((table) => ({ path: `${TABLES}/${table.id}.ts`, content: tableSource(table) })),
    { path: SCHEMA, content: schemaSource(tables.map((table) => table.id)) },
    ...events.map((event) => ({
      path: eventFile(folderOf(`events/${event.id}`, event.module), event.id).path,
      content: eventSource(event),
    })),
  ];

  // A package per shared module, whatever number of its events and blocks are.
  const packages = new Map<string, { blocks: boolean }>();
  for (const { document, module } of shared) {
    const name = packageName(module);
    packages.set(name, {
      blocks: (packages.get(name)?.blocks ?? false) || document.startsWith("blocks/"),
    });
  }
  for (const [name, { blocks: withBlocks }] of [...packages].toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    files.push(...packageFiles(name, withBlocks));
  }

  const generatedApps = apps.map((app) => {
    files.push(...generateApp(app.id));
    // It imports from a package the events it declares or uses, and the blocks it calls.
    const imported = shared
      .filter(({ document }) =>
        (document.startsWith("events/") ? users : callers).get(document)?.has(app.id),
      )
      .map(({ module }) => packageName(module));
    return { app, packages: [...new Set(imported)].toSorted() };
  });
  return { files, versions, apps: generatedApps };

  /** The code of one app: its workflows, controllers and modules. */
  function generateApp(app: string): GeneratedFile[] {
    const appFiles: GeneratedFile[] = [];
    const place = (module: string | undefined) => placeOf(module, app);
    const mine = toWrite.filter((item) => item.app === app);

    /** The workflow classes of each module, old versions included: its providers. */
    const providers = new Map<string, Import[]>();
    for (const { workflow, version, kept } of mine) {
      const file = workflowFile(place(workflow.module), fileName(workflow.id, kept));
      appFiles.push({ path: file.path, content: workflowSource(workflow, version, paths, kept) });
      const module = workflow.module ?? "";
      providers.set(module, [
        ...(providers.get(module) ?? []),
        { name: workflowClass(workflow.id, kept), from: file.alias },
      ]);
    }

    const controllers = new Map<string, Import>();
    for (const [module, list] of byModule(
      workflows.filter((w) => w.trigger.type === "http" && appOf(w.module) === app),
    )) {
      const at = place(module || undefined);
      appFiles.push({
        path: moduleFile(at, "controller").path,
        content: controllerSource(at, list, catalog),
      });
      controllers.set(module, {
        name: `${at.className}Controller`,
        from: moduleFile(at, "controller").alias,
      });
    }

    // A module declares its own events, and those of the modules of other apps its workflows use.
    const declared = new Map<string, Set<string>>();
    const declare = (module: string, id: string) =>
      declared.set(module, (declared.get(module) ?? new Set()).add(id));
    for (const event of events.filter((e) => appOf(e.module) === app)) {
      declare(event.module ?? "", event.id);
    }
    for (const { workflow } of mine) {
      for (const id of usesOf(workflow).events) {
        const module = catalog.events.get(id)?.module;
        if (appOf(module) !== app) {
          declare(workflow.module ?? "", id);
        }
      }
    }

    // A module has a Nest module when it holds anything, itself or in a module under it.
    const withModule = new Set<string>();
    for (const module of [...providers.keys(), ...declared.keys(), ...controllers.keys()]) {
      for (let path: string | undefined = module || undefined; path; path = parentOf(path)) {
        withModule.add(path);
      }
    }
    const moduleImport = (path: string): Import => {
      const at = place(path);
      return { name: `${at.className}Module`, from: moduleFile(at, "module").alias };
    };
    const sorted = [...withModule].toSorted();
    const partsOf = (module: string): ModuleParts => ({
      controller: controllers.get(module),
      workflows: providers.get(module) ?? [],
      events: [...(declared.get(module) ?? [])].toSorted().map(eventImport),
      children: sorted
        .filter((other) => parentOf(other) === (module || undefined))
        .map(moduleImport),
    });
    for (const path of sorted) {
      appFiles.push({
        path: moduleFile(place(path), "module").path,
        content: moduleSource(place(path).className, partsOf(path)),
      });
    }
    appFiles.push({
      path: moduleFile(place(undefined), "module").path,
      content: appModuleSource(partsOf("")),
    });
    return appFiles;
  }
}
