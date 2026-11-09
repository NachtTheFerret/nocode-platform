// pnpm --filter @repo/generator generate <definition folder> <project folder>
// pnpm --filter @repo/generator blocks <project folder> <definition folder>
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { Issue } from "@repo/definition";

import { blockDocument } from "./blocks";
import { API_DIRECTORY, DB_DIRECTORY, DefinitionError, generate, type Versions } from "./generate";
import { readDefinition } from "./read";
import { wireProject } from "./wire";

function printIssues(issues: Issue[]) {
  for (const issue of issues) {
    console.error(`${issue.document} ${issue.path}: ${issue.message} (${issue.code})`);
  }
  process.exitCode = 1;
}

function readVersions(project: string): Versions | undefined {
  const path = join(project, API_DIRECTORY, "versions.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Versions) : undefined;
}

function runGenerate(definition: string, project: string) {
  const { documents, issues } = readDefinition(definition);
  if (issues.length > 0) {
    printIssues(issues);
    return;
  }
  try {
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
    execSync(
      `pnpm exec oxfmt ${API_DIRECTORY} ${DB_DIRECTORY} packages/db/src/schema.ts apps/api/src/app.module.ts apps/api/src/workflows/definitions.ts`,
      {
        cwd: project,
        stdio: "inherit",
      },
    );
    console.log(`${files.length} files written. Next: pnpm --filter @repo/db db:generate`);
  } catch (error) {
    if (error instanceof DefinitionError) {
      printIssues(error.issues);
      return;
    }
    throw error;
  }
}

async function runBlocks(project: string, definition: string) {
  const source = join(project, "apps/api/src/custom/blocks");
  const target = join(definition, "blocks");
  mkdirSync(target, { recursive: true });
  for (const file of existsSync(source) ? readdirSync(source).toSorted() : []) {
    if (!file.endsWith(".ts")) {
      continue;
    }
    const id = file.slice(0, -".ts".length);
    const module = (await import(pathToFileURL(join(source, file)).href)) as {
      default: Parameters<typeof blockDocument>[1];
    };
    const path = join(target, `${id}.json`);
    const previous = existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf8")) as Parameters<typeof blockDocument>[2])
      : undefined;
    writeFileSync(
      path,
      `${JSON.stringify(blockDocument(id, module.default, previous), null, 2)}\n`,
    );
    console.log(`blocks/${id}.json`);
  }
}

const [command, first, second] = process.argv.slice(2);
if (!first || !second || (command !== "generate" && command !== "blocks")) {
  console.error("Usage: generate <definition> <project> | blocks <project> <definition>");
  process.exitCode = 1;
} else if (command === "generate") {
  runGenerate(resolve(first), resolve(second));
} else {
  await runBlocks(resolve(first), resolve(second));
}
