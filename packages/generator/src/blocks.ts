import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import type { Documents } from "@repo/definition";
import { z } from "zod";

import { packageName } from "./layout";

/** A block as `defineBlock` gives it: what its document is made of. */
export interface DefinedBlock {
  name: string;
  input: z.ZodType;
  output: z.ZodType;
}

export interface BlockDocument {
  id: string;
  version: number;
  module?: string;
  label: string;
  input: unknown;
  output: unknown;
}

const subfolders = (path: string) =>
  existsSync(path)
    ? readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? [entry.name] : [],
      )
    : [];

/** Every `blocks/` folder under `directory`, with the module of its folder: none at the root. */
export function blockFolders(directory: string): { path: string; module: string | undefined }[] {
  const found: { path: string; module: string | undefined }[] = [];
  const visit = (path: string) => {
    for (const name of subfolders(path).toSorted()) {
      const child = join(path, name);
      if (name === "blocks") {
        const module = relative(directory, path).replaceAll("\\", "/");
        found.push({ path: child, module: module || undefined });
      } else {
        visit(child);
      }
    }
  };
  visit(directory);
  return found;
}

/**
 * The folders of the blocks: in each app, those of its modules; in a package, the blocks of the
 * module several apps use, named after it.
 */
export function blockFoldersOf(project: string, documents: Documents) {
  // A package holds the events and blocks of its module: a module with none has no package.
  const modules = new Map<string, string | undefined>([["shared", undefined]]);
  for (const document of [...documents.events, ...documents.blocks]) {
    const { module } = document as { module?: string };
    if (module) {
      modules.set(packageName(module), module);
    }
  }
  return [
    ...subfolders(join(project, "apps")).flatMap((app) => {
      const source = join(project, "apps", app, "src");
      return existsSync(source) ? blockFolders(source) : [];
    }),
    ...subfolders(join(project, "packages")).flatMap((name) => {
      const path = join(project, "packages", name, "src", "blocks");
      return modules.has(name) && existsSync(path) ? [{ path, module: modules.get(name) }] : [];
    }),
  ];
}

/** The blocks of a folder, by id: its `.ts` files, not their tests. */
export function blockIds(folder: string) {
  return readdirSync(folder)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .toSorted()
    .map((file) => file.slice(0, -".ts".length));
}

/** The block a file of `blocks/` exports by default. */
export async function importBlock(file: string): Promise<DefinedBlock> {
  const module = (await import(pathToFileURL(file).href)) as { default: DefinedBlock };
  return module.default;
}

/**
 * The copy of a block the editor reads, so that it never has to run the code of a project.
 * `module`: that of the folder the block is in, none at the root.
 */
export function blockDocument(
  id: string,
  block: DefinedBlock,
  previous?: BlockDocument,
  module?: string,
): BlockDocument {
  // What a step gives the block: a field with a default may be left out.
  const input = z.toJSONSchema(block.input, { io: "input" });
  const output = z.toJSONSchema(block.output);
  const unchanged =
    previous !== undefined &&
    previous.label === block.name &&
    JSON.stringify(previous.input) === JSON.stringify(input) &&
    JSON.stringify(previous.output) === JSON.stringify(output);
  return {
    id,
    version: previous ? previous.version + (unchanged ? 0 : 1) : 1,
    ...(module === undefined ? {} : { module }),
    label: block.name,
    input,
    output,
  };
}
