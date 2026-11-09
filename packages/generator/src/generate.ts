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

import { compareEvents, compareWorkflows } from "./compare";
import { type Catalog, controllerSource, eventsSource } from "./controller";
import { tablesIndexSource, tableSource } from "./fields";
import { camelCase, eventVariable, pascalCase, workflowFile, workflowVariable } from "./names";
import { RUNTIME_SOURCE } from "./runtime";
import { HEADER, json } from "./source";
import { workflowSource } from "./workflow";

export const API_DIRECTORY = "apps/api/src/generated";
export const DB_DIRECTORY = "packages/db/src/generated";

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

function indexSource(workflows: string[], events: string[]) {
  const imports = [
    `import type { EventDefinition, WorkflowDefinition } from "@repo/workflow";`,
    ...(events.length > 0 ? [`import { ${events.join(", ")} } from "./events";`] : []),
    ...workflows,
  ];
  return imports;
}

/**
 * Turns a definition into the files of a project. `previous` is what the last generation left:
 * a version a run may still be replaying is kept next to the new one.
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
  const blocks = documents.blocks.map((d) => blockSchema.parse(d));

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

  const files: GeneratedFile[] = [
    { path: `${DB_DIRECTORY}/index.ts`, content: tablesIndexSource(tables.map((t) => t.id)) },
    ...tables.map((table) => ({
      path: `${DB_DIRECTORY}/${table.id}.ts`,
      content: tableSource(table),
    })),
    { path: `${API_DIRECTORY}/runtime.ts`, content: RUNTIME_SOURCE },
    { path: `${API_DIRECTORY}/events.ts`, content: eventsSource(events) },
  ];

  const versions: Versions = {
    workflows: {},
    events: Object.fromEntries(events.map((event) => [event.id, event])),
  };
  /** The durable workflows the engine must know, with the import of each. */
  const durable: { variable: string; line: string }[] = [];

  function addWorkflow(workflow: Workflow, version: number, kept?: number) {
    const file = workflowFile(workflow.id, kept);
    files.push(
      {
        path: `${API_DIRECTORY}/workflows/${file}.ts`,
        content: workflowSource(workflow, version, kept),
      },
      {
        path: `${API_DIRECTORY}/workflows/${file}.json`,
        content: `${JSON.stringify(workflow, null, 2)}\n`,
      },
    );
    if (workflow.trigger.type !== "http") {
      const variable = workflowVariable(workflow.id, kept);
      durable.push({ variable, line: `import { ${variable} } from "./workflows/${file}";` });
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

  const http = workflows.filter((workflow) => workflow.trigger.type === "http");
  for (const workflow of http) {
    files.push({
      path: `${API_DIRECTORY}/controllers/${workflow.id}.ts`,
      content: controllerSource(workflow, catalog),
    });
  }

  const eventNames = events.map((event) => eventVariable(event.id));
  files.push(
    {
      path: `${API_DIRECTORY}/index.ts`,
      content: [
        HEADER("the definition"),
        ...indexSource(
          durable.map((d) => d.line),
          eventNames,
        ),
        "",
        `export const generatedWorkflows: readonly WorkflowDefinition[] = [${durable.map((d) => d.variable).join(", ")}];`,
        `export const generatedEvents: readonly EventDefinition[] = [${eventNames.join(", ")}];`,
      ].join("\n"),
    },
    {
      path: `${API_DIRECTORY}/module.ts`,
      content: [
        HEADER("the definition"),
        `import { Module } from "@nestjs/common";`,
        ...http.map(
          (w) => `import { ${pascalCase(w.id)}Controller } from ${json(`./controllers/${w.id}`)};`,
        ),
        "",
        `@Module({ controllers: [${http.map((w) => `${pascalCase(w.id)}Controller`).join(", ")}] })`,
        "export class GeneratedModule {}",
      ].join("\n"),
    },
    { path: `${API_DIRECTORY}/versions.json`, content: `${JSON.stringify(versions, null, 2)}\n` },
  );
  return { files, versions };
}
