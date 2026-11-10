import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import type { Documents } from "@repo/definition";
import { format, type FormatConfig } from "oxfmt";

import type { GeneratedFile, Versions } from "./generate";
import { packageName } from "./layout";
import { type BaseOptions, generateMonorepo } from "./monorepo";

/** What a generation leaves for the next one: kept by the platform, not in the project. */
export interface GenerationState {
  versions: Versions;
  /** The files it wrote, so that the next one removes those it no longer writes. */
  files: string[];
}

/**
 * Writes the files of a generation, and removes those the previous one wrote and this one does
 * not: a workflow removed from the definition leaves no file behind. Other files are left alone.
 */
export function writeGeneration(project: string, files: GeneratedFile[], previous: string[] = []) {
  const written = new Set(files.map((file) => file.path));
  for (const path of previous) {
    if (!written.has(path) && existsSync(join(project, path))) {
      rmSync(join(project, path));
    }
  }
  for (const file of files) {
    const path = join(project, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content);
  }
}

/** Every `blocks/` folder under `directory`, with the module of its folder: none at the root. */
export function blockFolders(directory: string): { path: string; module: string | undefined }[] {
  const found: { path: string; module: string | undefined }[] = [];
  const visit = (path: string) => {
    for (const name of readdirSync(path).toSorted()) {
      const child = join(path, name);
      if (!statSync(child).isDirectory()) {
        continue;
      }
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

const subfolders = (path: string) =>
  existsSync(path)
    ? readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? [entry.name] : [],
      )
    : [];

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

const FORMATTED = /\.(ts|json|jsonc|md|ya?ml)$/;

/**
 * The files as the project's formatter leaves them, with the project's own configuration: the
 * project needs nothing installed for that. Code that does not parse, such as an expression of the
 * definition that is not TypeScript, is reported here.
 */
export async function formatFiles(files: GeneratedFile[]): Promise<GeneratedFile[]> {
  const config = files.find((file) => file.path === ".oxfmtrc.json");
  const {
    $schema: _schema,
    ignorePatterns: _ignored,
    ...options
  } = config
    ? (JSON.parse(config.content) as FormatConfig & { $schema?: string; ignorePatterns?: unknown })
    : {};
  return Promise.all(
    files.map(async (file) => {
      if (!FORMATTED.test(file.path)) {
        return file;
      }
      const { code, errors } = await format(file.path, file.content, options);
      if (errors.length > 0) {
        throw new Error(`${file.path} cannot be formatted: ${JSON.stringify(errors[0])}`);
      }
      return { ...file, content: code };
    }),
  );
}

/**
 * Generates the whole monorepo of a definition into `project`, formatted. Throws a
 * `DefinitionError` before writing anything if the definition cannot be generated.
 */
export async function generateInto(
  project: string,
  documents: Documents,
  previous?: GenerationState,
  options?: BaseOptions,
): Promise<GenerationState> {
  const { files, versions } = generateMonorepo(documents, previous?.versions, options);
  writeGeneration(project, await formatFiles(files), previous?.files);
  return { versions, files: files.map((file) => file.path) };
}
