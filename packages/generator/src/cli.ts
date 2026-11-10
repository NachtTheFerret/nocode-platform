// pnpm --filter @repo/generator generate <definition folder> <project folder>
// pnpm --filter @repo/generator blocks <project folder> <definition folder>
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { Issue } from "@repo/definition";

import { blockDocument } from "./blocks";
import { DefinitionError } from "./generate";
import { blockFoldersOf, generateInto, type GenerationState } from "./project";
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
    const { state, changed, conflicts } = await generateInto(project, documents, previous);
    // The project has the result, conflicts included: the next generation starts from this one.
    writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
    console.log(`${changed.length} files written, merged or removed.`);
    if (conflicts.length > 0) {
      console.error(
        `To look at, where the project and the generation changed the same thing:\n${conflicts
          .map((path) => `  ${path}`)
          .join("\n")}`,
      );
      process.exitCode = 1;
      return;
    }
    console.log("Next: pnpm --filter @repo/db db:generate");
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
  const { documents } = readDefinition(definition);
  for (const folder of blockFoldersOf(project, documents)) {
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
