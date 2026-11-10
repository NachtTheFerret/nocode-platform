import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { type Documents } from "@repo/definition";

import { DefinitionError, type GeneratedFile, generate, type Versions } from "./generate";

/** The files every monorepo starts from: the project's own base, not the owner's template. */
export const BASE = join(import.meta.dirname, "..", "base");

/** Renamed when written: in the base, they would apply to the platform itself. */
const RENAMED: Record<string, string> = {
  gitignore: ".gitignore",
  "oxlint-config.ts": "oxlint.config.ts",
};

/** `Ma Boutique` → `ma-boutique`: what package.json and Docker accept as a name. */
export function projectName(title: string) {
  return title
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function baseFiles(directory = BASE): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? baseFiles(path) : [path];
  });
}

/** The base, with the names of the project put in. */
export function baseOf(title: string): GeneratedFile[] {
  const name = projectName(title);
  return baseFiles().map((path) => {
    const file = relative(BASE, path).replaceAll("\\", "/");
    return {
      path: RENAMED[file] ?? file,
      content: readFileSync(path, "utf8")
        .replaceAll("{{PROJECT_NAME}}", name)
        .replaceAll("{{PROJECT_TITLE}}", title),
    };
  });
}

/**
 * The whole monorepo of a definition: the base, then the code of the definition. Nothing in it
 * comes from the template of the owner's own apps.
 */
export function generateMonorepo(documents: Documents, previous?: Versions) {
  const generation = generate(documents, previous);
  const title = (documents.app as { name: string }).name;
  if (!projectName(title)) {
    throw new DefinitionError([
      {
        document: "app",
        path: "name",
        code: "invalid_name",
        message: "The name of the app gives no name for the project: use letters or digits",
      },
    ]);
  }
  return { ...generation, files: [...baseOf(title), ...generation.files] };
}
