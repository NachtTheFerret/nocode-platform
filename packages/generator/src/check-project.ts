// pnpm --filter @repo/generator check-project [--keep]
//
// Generates the test definitions into a real project, made from the template in a folder next to
// the platform, and runs the full check of that project with the tests of fixtures/: the code the
// generator writes, compiled, linted and run as a user would run it. Nothing of it touches the
// platform: the project has its own containers, on ports of its own.
import { execSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { Documents } from "@repo/definition";

import { blockDocument } from "./blocks";
import { API_DIRECTORY, DB_DIRECTORY } from "./generate";
import { generateInto } from "./project";
import { readDefinition } from "./read";

const PLATFORM = resolve(import.meta.dirname, "../../..");
const FIXTURES = resolve(import.meta.dirname, "../fixtures");
const BOUTIQUE = resolve(PLATFORM, "packages/definition/src/fixtures/boutique");
const PROJECT = resolve(PLATFORM, "..", "nocode-check-project");

/** Its own ports: the infrastructure of the platform keeps running. */
const PORTS: [number, number][] = [
  [5432, 55432],
  [6379, 56379],
];

function run(command: string, cwd = PROJECT) {
  console.log(`\n$ ${command}`);
  execSync(command, { cwd, stdio: "inherit" });
}

function output(command: string, cwd = PROJECT) {
  return execSync(command, { cwd, encoding: "utf8" }).trim();
}

/** Its containers, then the folder: removed without following the links of node_modules. */
function removeProject() {
  if (!existsSync(PROJECT)) {
    return;
  }
  if (existsSync(join(PROJECT, "docker/compose.yaml"))) {
    run("docker compose -f docker/compose.yaml down -v --remove-orphans");
  }
  if (process.platform === "win32") {
    execSync(`cmd /c rmdir /s /q "${PROJECT}"`, { stdio: "inherit" });
  } else {
    execSync(`rm -rf "${PROJECT}"`, { stdio: "inherit" });
  }
}

function moveToOwnPorts() {
  const files = output("git ls-files docker/compose.yaml *.env.example").split("\n");
  for (const file of files.filter(Boolean)) {
    const path = join(PROJECT, file);
    let content = readFileSync(path, "utf8");
    for (const [from, to] of PORTS) {
      content = content
        .replaceAll(`127.0.0.1:${from}:${from}`, `127.0.0.1:${to}:${from}`)
        .replaceAll(`localhost:${from}`, `localhost:${to}`);
    }
    writeFileSync(path, content);
  }
}

/** The boutique and the operations, as one definition: the documents of two folders. */
function readFixtures(versioned: "before" | "after"): Documents {
  const boutique = readDefinition(BOUTIQUE);
  const operations = readDefinition(join(FIXTURES, "operations"));
  const issues = [...boutique.issues, ...operations.issues.filter((i) => i.document !== "app")];
  if (issues.length > 0) {
    throw new Error(`The fixtures cannot be read: ${JSON.stringify(issues)}`);
  }
  const workflows = [...boutique.documents.workflows, ...operations.documents.workflows];
  const before = JSON.parse(readFileSync(join(FIXTURES, "job-versioned.before.json"), "utf8"));
  return {
    app: boutique.documents.app,
    tables: [...boutique.documents.tables, ...operations.documents.tables],
    events: [...boutique.documents.events, ...operations.documents.events],
    workflows:
      versioned === "after"
        ? workflows
        : workflows.map((workflow) =>
            (workflow as { id: string }).id === before.id ? before : workflow,
          ),
    blocks: boutique.documents.blocks,
  };
}

/** Every file the generation writes or connects, with its content. */
function snapshot() {
  const files = new Map<string, string>();
  const visit = (path: string) => {
    if (statSync(path).isDirectory()) {
      readdirSync(path).forEach((name) => visit(join(path, name)));
    } else {
      files.set(relative(PROJECT, path), readFileSync(path, "utf8"));
    }
  };
  for (const path of [API_DIRECTORY, DB_DIRECTORY, "packages/db/src/schema.ts"]) {
    visit(join(PROJECT, path));
  }
  return files;
}

async function checkBlock() {
  const block = join(PROJECT, "apps/api/src/custom/blocks/send-invoice.ts");
  const module = (await import(pathToFileURL(block).href)) as {
    default: Parameters<typeof blockDocument>[1];
  };
  const read = blockDocument("send-invoice", module.default);
  const expected = JSON.parse(
    readFileSync(join(BOUTIQUE, "blocks/send-invoice.json"), "utf8"),
  ) as typeof read;
  const shape = (document: typeof read) =>
    JSON.stringify([
      document.label,
      (document.input as { required: string[] }).required.toSorted(),
      (document.output as { required: string[] }).required.toSorted(),
    ]);
  if (shape(read) !== shape(expected)) {
    throw new Error("The document of the block is not the one of the definition");
  }
}

async function main() {
  const keep = process.argv.includes("--keep");
  const { version, features } = JSON.parse(
    readFileSync(join(PLATFORM, "template.json"), "utf8"),
  ) as { version: string; features: string[] };
  const template = output("git remote get-url template", PLATFORM);

  removeProject();
  run(`git clone --quiet ${template} "${PROJECT}"`, PLATFORM);
  run(`git checkout --quiet ${version}`);
  moveToOwnPorts();
  run("pnpm install --frozen-lockfile");
  run(
    `pnpm bootstrap nocode-check-project --features ${features.join(",")} --template-version ${version}`,
  );

  // What the user writes by hand, then two generations: the second breaks job-versioned.
  cpSync(
    join(FIXTURES, "send-invoice.ts"),
    join(PROJECT, "apps/api/src/custom/blocks/send-invoice.ts"),
  );
  generateInto(PROJECT, readFixtures("before"));
  generateInto(PROJECT, readFixtures("after"));
  cpSync(join(FIXTURES, "boutique.test.ts"), join(PROJECT, "apps/api/src/boutique.test.ts"));

  const generated = snapshot();
  generateInto(PROJECT, readFixtures("after"));
  const again = snapshot();
  const changed = [...again].filter(([path, content]) => generated.get(path) !== content);
  if (changed.length > 0 || again.size !== generated.size) {
    const paths = changed.map(([path]) => path).join(", ");
    throw new Error(`A generation of the same definition changed: ${paths}`);
  }
  await checkBlock();

  run("pnpm --filter @repo/db db:generate --name generated");
  run("pnpm --filter @repo/db db:migrate");
  run("pnpm --filter @repo/db db:migrate:test");
  run("pnpm format:check");
  run("pnpm turbo run lint typecheck test build");

  console.log("\nThe generated project passes its full check.");
  if (keep) {
    console.log(`Kept: ${PROJECT}. The next check-project removes it.`);
  } else {
    removeProject();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error(`\nKept for a look: ${PROJECT}. The next check-project removes it.`);
  process.exitCode = 1;
}
