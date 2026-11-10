import type { Issue } from "@repo/definition";

import { eventFile as eventFileName, pascalCase } from "./names";

// Where everything goes in the project, as one would file it by hand: a folder per module, the
// tables of every app in packages/db.

export const SRC = "apps/api/src";
export const TABLES = "packages/db/src/tables";
export const SCHEMA = "packages/db/src/schema.ts";
export const APP_MODULE = `${SRC}/app.module.ts`;
export const RUNTIME = `${SRC}/workflows/runtime.ts`;
export const RUNTIME_IMPORT = "#src/workflows/runtime";

/** The folder of a module and the names of its files. The root is the app itself. */
export interface Place {
  /** `shop/items`, or undefined for the root. */
  path: string | undefined;
  dir: string;
  /** What imports it: `#src/shop/items`. */
  alias: string;
  /** Of its files: `items.module.ts`, `items.controller.ts`, `items.events.ts`. */
  name: string;
  /** Of its classes: `ShopItemsModule`, `ShopItemsController`. */
  className: string;
}

export function placeOf(path: string | undefined): Place {
  if (!path) {
    return { path: undefined, dir: SRC, alias: "#src", name: "app", className: "App" };
  }
  return {
    path,
    dir: `${SRC}/${path}`,
    alias: `#src/${path}`,
    name: path.split("/").at(-1)!,
    className: pascalCase(path.replaceAll("/", "-")),
  };
}

export const parentOf = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : undefined;

/** The folder of the workflows of a module: the root shares that of the engine. */
export const workflowFile = (place: Place, file: string) => ({
  path: `${place.dir}/workflows/${file}.ts`,
  alias: `${place.alias}/workflows/${file}`,
});

export const moduleFile = (place: Place, kind: "module" | "controller") => ({
  path: `${place.dir}/${place.name}.${kind}.ts`,
  alias: `${place.alias}/${place.name}.${kind}`,
});

export const blockImport = (place: Place, id: string) => `${place.alias}/blocks/${id}`;

/** One file per event, in the `events/` folder of its module. */
export const eventFile = (place: Place, id: string) => ({
  path: `${place.dir}/events/${eventFileName(id)}.ts`,
  alias: `${place.alias}/events/${eventFileName(id)}`,
});

/** Folders of the template, and folders a module has for itself: the root has them too. */
const TAKEN_AT_THE_TOP = new Set(["app", "health"]);
const TAKEN_IN_A_MODULE = new Set(["blocks", "events", "workflows"]);
/** Files the engine has in the folder of the workflows of the root. */
const TAKEN_AT_THE_ROOT = new Set(["runtime"]);

interface Filed {
  id: string;
  module?: string | undefined;
}

/** What would land on a folder or a file that already has a use. */
export function refusePlaces(documents: { folder: string; items: Filed[] }[]): Issue[] {
  const issues: Issue[] = [];
  const classes = new Map<string, string>([["App", "the root"]]);
  for (const { folder, items } of documents) {
    for (const item of items) {
      const document = `${folder}/${item.id}`;
      if (item.module) {
        const [top, ...rest] = item.module.split("/");
        if (TAKEN_AT_THE_TOP.has(top!) || [top!, ...rest].some((s) => TAKEN_IN_A_MODULE.has(s))) {
          issues.push({
            document,
            path: "module",
            code: "reserved_module",
            message: `${item.module} would be a folder the project already uses`,
          });
          continue;
        }
        // Every module up the path becomes a class too.
        const segments = item.module.split("/");
        for (let depth = 1; depth <= segments.length; depth += 1) {
          const path = segments.slice(0, depth).join("/");
          const name = placeOf(path).className;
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
      } else if (folder === "workflows" && TAKEN_AT_THE_ROOT.has(item.id)) {
        issues.push({
          document,
          path: "id",
          code: "reserved_name",
          message: `At the root, ${item.id} is a file of the engine: give it a module`,
        });
      }
    }
  }
  return issues;
}
