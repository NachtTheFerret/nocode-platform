import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Documents } from "@repo/definition";

import { API_DIRECTORY, DB_DIRECTORY, generate, type Versions } from "./generate";
import { wireProject } from "./wire";

const WIRED = [
  "packages/db/src/schema.ts",
  "apps/api/src/app.module.ts",
  "apps/api/src/workflows/definitions.ts",
];

/** What the last generation left in a project, to compare the next one with. */
export function readVersions(project: string): Versions | undefined {
  const path = join(project, API_DIRECTORY, "versions.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Versions) : undefined;
}

/**
 * Generates a definition into a project made from the template: the generated folders are
 * written anew, connected to the project once, and formatted by the project's own formatter.
 * Throws a `DefinitionError` before writing anything if the definition cannot be generated.
 */
export function generateInto(project: string, documents: Documents) {
  const { files } = generate(documents, readVersions(project));
  for (const directory of [API_DIRECTORY, DB_DIRECTORY]) {
    rmSync(join(project, directory), { recursive: true, force: true });
  }
  for (const file of files) {
    const path = join(project, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content);
  }
  wireProject({
    read: (path) => readFileSync(join(project, path), "utf8"),
    write: (path, content) => writeFileSync(join(project, path), content),
  });
  execSync(`pnpm exec oxfmt ${[API_DIRECTORY, DB_DIRECTORY, ...WIRED].join(" ")}`, {
    cwd: project,
    stdio: "inherit",
  });
  return files.length;
}
