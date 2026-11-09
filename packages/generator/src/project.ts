import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import type { Documents } from "@repo/definition";

import { type GeneratedFile, generate, type Versions } from "./generate";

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

/**
 * Generates a definition into a project, and formats what it wrote with the project's own
 * formatter. Throws a `DefinitionError` before writing anything if the definition cannot be
 * generated.
 */
export function generateInto(
  project: string,
  documents: Documents,
  previous?: GenerationState,
): GenerationState {
  const { files, versions } = generate(documents, previous?.versions);
  writeGeneration(project, files, previous?.files);
  const paths = files.map((file) => file.path);
  execSync(`pnpm exec oxfmt ${paths.map((path) => `"${path}"`).join(" ")}`, {
    cwd: project,
    stdio: "inherit",
  });
  return { versions, files: paths };
}
