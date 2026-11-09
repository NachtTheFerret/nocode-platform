// pnpm --filter @repo/generator generate <definition folder> <project folder>
// pnpm --filter @repo/generator blocks <project folder> <definition folder>
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { Issue } from "@repo/definition";

import { blockDocument } from "./blocks";
import { DefinitionError } from "./generate";
import { generateInto } from "./project";
import { readDefinition } from "./read";

function printIssues(issues: Issue[]) {
  for (const issue of issues) {
    console.error(`${issue.document} ${issue.path}: ${issue.message} (${issue.code})`);
  }
  process.exitCode = 1;
}

function runGenerate(definition: string, project: string) {
  const { documents, issues } = readDefinition(definition);
  if (issues.length > 0) {
    printIssues(issues);
    return;
  }
  try {
    const count = generateInto(project, documents);
    console.log(`${count} files written. Next: pnpm --filter @repo/db db:generate`);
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
