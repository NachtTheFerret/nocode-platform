// pnpm --filter @repo/generator generate <definition folder> <project folder>
// pnpm --filter @repo/generator blocks <project folder> <definition folder>
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import type { Issue } from "@repo/definition";

import {
  blockDocument,
  type BlockDocument,
  blockFilesOf,
  importBlock,
  repeatedBlocks,
} from "./blocks";
import { DefinitionError } from "./generate";
import { generateInto, type GenerationState } from "./project";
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
    // Whole or not at all: a state cut short could not be read, and the next generation would
    // have neither its versions nor its base.
    const next = `${statePath}.next`;
    writeFileSync(next, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(next, statePath);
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
    console.log(
      `Next, in ${project}: pnpm install, then pnpm bootstrap the first time, or pnpm --filter @repo/db db:generate if a table changed.`,
    );
  } catch (error) {
    if (error instanceof DefinitionError) {
      printIssues(error.issues);
      return;
    }
    throw error;
  }
}

async function runBlocks(project: string, definition: string) {
  const { documents } = readDefinition(definition);
  const files = blockFilesOf(project, documents);
  // Each would write blocks/<id>.json over the other: refused before any block runs.
  const repeated = repeatedBlocks(files);
  if (repeated.size > 0) {
    for (const [id, folders] of repeated) {
      const listed = folders.map(
        (folder) => `  ${relative(project, folder).replaceAll("\\", "/")}`,
      );
      console.error(
        `The block ${id} is in several folders, for one document:\n${listed.join("\n")}`,
      );
    }
    process.exitCode = 1;
    return;
  }
  const target = join(definition, "blocks");
  mkdirSync(target, { recursive: true });
  for (const { id, folder, module } of files) {
    const block = await importBlock(join(folder, `${id}.ts`));
    const path = join(target, `${id}.json`);
    const previous = existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf8")) as BlockDocument)
      : undefined;
    const document = blockDocument(id, block, previous, module);
    writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`);
    console.log(`blocks/${id}.json`);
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
