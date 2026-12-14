import type { Issue, Workflow } from "@repo/definition";

import { camelCase, eventFile as eventFileName, pascalCase } from "./names";

// Where everything goes in the project, as one would file it by hand: an app per folder of
// apps/, a folder per module in it, the tables of every app in packages/db, and what several
// apps use of a module in a package of its own.

export const TABLES = "packages/db/src/tables";
export const SCHEMA = "packages/db/src/schema.ts";
/** What generated code uses next to the engine: `defineBlock`, `httpRequest`, `toResponse`. */
export const RUNTIME_IMPORT = "@repo/workflow/runtime";

/** The code of an app. */
const srcOf = (app: string) => `apps/${app}/src`;

/** Where files go, and how code imports them. */
export interface Folder {
  dir: string;
  /** `#src/shop/items` in an app, `@repo/shop-items` for a package. */
  alias: string;
}

/** The folder of a module in an app, and the names of its files. The root is the app itself. */
export interface Place extends Folder {
  /** `shop/items`, or undefined for the root. */
  path: string | undefined;
  /** Of its files: `items.module.ts`, `items.controller.ts`. */
  name: string;
  /** Of its classes: `ShopItemsModule`, `ShopItemsController`. */
  className: string;
}

export function placeOf(path: string | undefined, app: string): Place {
  if (!path) {
    return { path: undefined, dir: srcOf(app), alias: "#src", name: "app", className: "App" };
  }
  return {
    path,
    dir: `${srcOf(app)}/${path}`,
    alias: `#src/${path}`,
    name: path.split("/").at(-1)!,
    className: pascalCase(path.replaceAll("/", "-")),
  };
}

/** The package of what several apps use of a module: `orders-shipping`; `shared` for the root. */
export const packageName = (module: string | undefined) =>
  module === undefined ? "shared" : module.replaceAll("/", "-");

/** A package holds one module: its events and its blocks are in their folders of its `src/`. */
export function packageFolder(module: string | undefined): Folder {
  const name = packageName(module);
  return { dir: `packages/${name}/src`, alias: `@repo/${name}` };
}

/** The packages of every project, and their tooling: no module may take their names. */
const BASE_PACKAGES = new Set([
  "db",
  "env",
  "logger",
  "queue",
  "workflow",
  "tsconfig",
  "vitest-config",
  "rspack-config",
]);

export const parentOf = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : undefined;

/**
 * One file per workflow, in the `workflows/` folder of its module (ADR 0020, revised): the suffix
 * still says what it is.
 */
export const workflowFile = (place: Folder, file: string) => ({
  path: `${place.dir}/workflows/${file}.workflow.ts`,
  alias: `${place.alias}/workflows/${file}.workflow`,
});

export const moduleFile = (place: Place, kind: "module" | "controller") => ({
  path: `${place.dir}/${place.name}.${kind}.ts`,
  alias: `${place.alias}/${place.name}.${kind}`,
});

export const blockFile = (folder: Folder, id: string) => ({
  path: `${folder.dir}/blocks/${id}.ts`,
  alias: `${folder.alias}/blocks/${id}`,
});

/**
 * One file per event, in the `events/` folder of its module, or of its package (ADR 0020, revised):
 * the suffix still says what it is.
 */
export const eventFile = (folder: Folder, id: string) => ({
  path: `${folder.dir}/events/${eventFileName(id)}.event.ts`,
  alias: `${folder.alias}/events/${eventFileName(id)}.event`,
});

/**
 * At the top of an app, the modules app.module.ts has already: the root's own (`AppModule`) and
 * those of the base. In any module, the folders a module has for itself.
 */
const TAKEN_AT_THE_TOP = new Set(["admin", "app", "database", "env", "health", "logger", "valkey"]);
const TAKEN_IN_A_MODULE = new Set(["blocks", "events", "workflows"]);

interface Filed {
  id: string;
  module?: string | undefined;
}

/** What would land on a folder or a file that already has a use. */
export function refusePlaces(documents: { folder: string; items: Filed[] }[]): Issue[] {
  const issues: Issue[] = [];
  const classes = new Map<string, string>();
  for (const { folder, items } of documents) {
    for (const item of items) {
      if (!item.module) {
        continue;
      }
      const document = `${folder}/${item.id}`;
      const segments = item.module.split("/");
      if (TAKEN_AT_THE_TOP.has(segments[0]!) || segments.some((s) => TAKEN_IN_A_MODULE.has(s))) {
        issues.push({
          document,
          path: "module",
          code: "reserved_module",
          message: `${item.module} would be a folder the project already uses`,
        });
        continue;
      }
      // Every module up the path becomes a class too.
      for (let depth = 1; depth <= segments.length; depth += 1) {
        const path = segments.slice(0, depth).join("/");
        const name = placeOf(path, "").className;
        const other = classes.get(name);
        if (other !== undefined && other !== path) {
          issues.push({
            document,
            path: "module",
            code: "same_variable",
            message: `${path} and ${other} would have the same class in the code`,
          });
        }
        classes.set(name, path);
      }
    }
  }
  return issues;
}

/**
 * What the model of an API answers itself, before any workflow: its health checks, and its OpenAPI
 * documentation, which `SwaggerModule.setup("docs")` serves in JSON and YAML too.
 */
const BASE_ROUTES = new Map([
  ["GET /health", "its health checks"],
  ["GET /docs", "its documentation"],
  ["GET /docs-json", "its documentation"],
  ["GET /docs-yaml", "its documentation"],
]);

/** Every route under it belongs to the base: the admin API, whatever its version. */
const BASE_PREFIXES = new Map([["/admin", "its admin API"]]);

/**
 * The method names of the base's controllers: each is the operationId of its route, which must be
 * unique in the API. A test compares them with the controllers.
 */
export const BASE_OPERATIONS = new Map([
  ["checkHealth", "its health checks"],
  ...[
    "adminReadMeta",
    "adminListWorkflows",
    "adminListRuns",
    "adminRunFacets",
    "adminRunStats",
    "adminDurationStats",
    "adminStepStats",
    "adminErrorStats",
    "adminReadMetrics",
    "adminReadLogs",
    "adminReadRun",
    "adminReadStep",
    "adminReadEngine",
    "adminReadApp",
    "adminListInstances",
    "adminListTables",
    "adminListRows",
    "adminInsertRow",
    "adminInsertRows",
    "adminUpdateRow",
    "adminDeleteRows",
    "adminCancelRun",
    "adminPauseRun",
    "adminResumeRun",
    "adminRetryRun",
    "adminRelaunchRun",
    "adminSetWorkflowEnabled",
  ].map((operation): [string, string] => [operation, "its admin API"]),
  ...[
    "adminTestListBreakpoints",
    "adminTestSetBreakpoints",
    "adminTestStartRun",
    "adminTestResumeRun",
    "adminTestAdvanceRun",
    "adminTestEmitEvent",
    "adminTestListEvents",
    "adminTestResetDatabase",
    "adminTestSendRequest",
  ].map((operation): [string, string] => [operation, "its test mode"]),
]);

/**
 * A workflow on a route of the base would never answer, and one named as a method of the base would
 * give the API a second operation of that name: every app has these. Express ignores the case and
 * a final slash.
 */
export function refuseBaseRoutes(workflows: Workflow[]): Issue[] {
  return workflows.flatMap((workflow) => {
    if (workflow.trigger.type !== "http") {
      return [];
    }
    const { method, path } = workflow.trigger;
    const shape = path.replace(/(.)\/$/, "$1").toLowerCase();
    const issues: Issue[] = [];
    const taken =
      BASE_ROUTES.get(`${method} ${shape}`) ??
      [...BASE_PREFIXES].find(
        ([prefix]) => shape === prefix || shape.startsWith(`${prefix}/`),
      )?.[1];
    if (taken !== undefined) {
      issues.push({
        document: `workflows/${workflow.id}`,
        path: "trigger.path",
        code: "same_route",
        message: `The app answers ${method} ${path} already, with ${taken}`,
      });
    }
    const operation = camelCase(workflow.id);
    const owner = BASE_OPERATIONS.get(operation);
    if (owner !== undefined) {
      issues.push({
        document: `workflows/${workflow.id}`,
        path: "id",
        code: "same_operation",
        message: `The app has an operation ${operation} already, for ${owner}`,
      });
    }
    return issues;
  });
}

/**
 * The packages of the modules several apps use: a name the project has already, or two modules
 * with one name, would mix two packages. `shared` (the root's) may meet a module named so.
 */
export function refusePackages(shared: { document: string; module: string | undefined }[]) {
  const issues: Issue[] = [];
  const owners = new Map<string, string | undefined>();
  for (const { document, module } of shared) {
    const name = packageName(module);
    const taken = BASE_PACKAGES.has(name);
    const other = owners.get(name);
    if (taken || (owners.has(name) && other !== module)) {
      issues.push({
        document,
        path: "module",
        code: "package_taken",
        message: `Several apps use it: it would go to the package @repo/${name}, which ${taken ? "the project has already" : `${other ?? "the root"} uses`}`,
      });
    }
    owners.set(name, module);
  }
  return issues;
}
