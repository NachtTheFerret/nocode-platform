// pnpm --filter @repo/generator generate <definition folder> <project folder>
// pnpm --filter @repo/generator blocks <project folder> <definition folder>
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { Issue } from "@repo/definition";

import { blockDocument } from "./blocks";
import { DefinitionError } from "./generate";
import { SRC } from "./layout";
import { blockFolders, generateInto, type GenerationState } from "./project";
import { readDefinition } from "./read";

/** Kept next to the definition, on the side of the platform: never in the project. */
const STATE = "generation.json";

function printIssues(issues: Issue[]) {
  for (const issue of issues) {
    console.error(`${issue.document} ${issue.path}: ${issue.message} (${issue.code})`);
  }
  process.exitCode = 1;
}

async function runGenerate(definition: string, project: string) {
  const { documents, issues } = readDefinition(definition);
  if (issues.length > 0) {
    printIssues(issues);
    return;
  }
  const statePath = join(definition, STATE);
  const previous = existsSync(statePath)
    ? (JSON.parse(readFileSync(statePath, "utf8")) as GenerationState)
    : undefined;
  try {
    const state = await generateInto(project, documents, previous);
    writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
    console.log(`${state.files.length} files written. Next: pnpm --filter @repo/db db:generate`);
  } catch (error) {
    if (error instanceof DefinitionError) {
      printIssues(error.issues);
      return;
    }
    throw error;
  }
}

async function runBlocks(project: string, definition: string) {
  const target = join(definition, "blocks");
  mkdirSync(target, { recursive: true });
  const source = join(project, SRC);
  for (const folder of existsSync(source) ? blockFolders(source) : []) {
    for (const file of readdirSync(folder.path).toSorted()) {
      if (!file.endsWith(".ts")) {
        continue;
      }
      const id = file.slice(0, -".ts".length);
      const module = (await import(pathToFileURL(join(folder.path, file)).href)) as {
        default: Parameters<typeof blockDocument>[1];
      };
      const path = join(target, `${id}.json`);
      const previous = existsSync(path)
        ? (JSON.parse(readFileSync(path, "utf8")) as Parameters<typeof blockDocument>[2])
        : undefined;
      const document = blockDocument(id, module.default, previous, folder.module);
      writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`);
      console.log(`blocks/${id}.json`);
    }
  }
}

const [command, first, second] = process.argv.slice(2);
if (!first || !second || (command !== "generate" && command !== "blocks")) {
  console.error("Usage: generate <definition> <project> | blocks <project> <definition>");
  process.exitCode = 1;
} else if (command === "generate") {
  await runGenerate(resolve(first), resolve(second));
} else {
  await runBlocks(resolve(first), resolve(second));
}
