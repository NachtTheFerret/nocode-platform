// pnpm --filter @repo/generator check-project [--keep]
//
// Generates the whole monorepo of the test definitions, in a folder next to the platform, and
// runs it as its user would: install, bootstrap, then the full check with the tests of fixtures/.
// Two APIs: the boutique, and shipping, which serves orders/shipping and shares with it events
// and a block through packages.
// Nothing of it touches the platform: the project has its own containers, on ports of its own.
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { Documents } from "@repo/definition";

import { blockDocument } from "./blocks";
import { generateInto, type GenerationState } from "./project";
import { readDefinition } from "./read";

const PLATFORM = resolve(import.meta.dirname, "../../..");
const FIXTURES = resolve(import.meta.dirname, "../fixtures");
const BOUTIQUE = resolve(PLATFORM, "packages/definition/src/fixtures/boutique");
const PROJECT = resolve(PLATFORM, "..", "nocode-check-project");
/**
 * Where the user writes the block by hand: in the package of its module, as both apps call it.
 * The generator tests say so: a block that is not there fails the typecheck.
 */
const BLOCK = "packages/billing/src/blocks/send-invoice.ts";

/** Its own ports: the infrastructure of the platform keeps running. */
const PORTS: [number, number][] = [
  [5432, 55432],
  [6379, 56379],
];

function run(command: string, cwd = PROJECT) {
  console.log(`\n$ ${command}`);
  execSync(command, { cwd, stdio: "inherit" });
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

/** docker/compose.yaml and every .env.example: where the ports are written. */
function portFiles() {
  const folders = [
    "docker",
    ...["apps", "packages"].flatMap((parent) =>
      readdirSync(join(PROJECT, parent)).map((name) => `${parent}/${name}`),
    ),
  ];
  return [
    "docker/compose.yaml",
    ...folders
      .map((folder) => `${folder}/.env.example`)
      .filter((file) => existsSync(join(PROJECT, file))),
  ];
}

function moveToOwnPorts() {
  for (const file of portFiles()) {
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
  const issues = [...boutique.issues, ...operations.issues.filter((i) => i.document !== "project")];
  if (issues.length > 0) {
    throw new Error(`The fixtures cannot be read: ${JSON.stringify(issues)}`);
  }
  const workflows = [...boutique.documents.workflows, ...operations.documents.workflows];
  const before = JSON.parse(readFileSync(join(FIXTURES, "job-versioned.before.json"), "utf8"));
  return {
    project: boutique.documents.project,
    apps: [
      ...boutique.documents.apps,
      JSON.parse(readFileSync(join(FIXTURES, "shipping.json"), "utf8")),
    ],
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

/** The files a generation wrote, with their content. */
function snapshot(state: GenerationState) {
  return new Map(state.files.map((path) => [path, readFileSync(join(PROJECT, path), "utf8")]));
}

async function checkBlock() {
  const block = join(PROJECT, BLOCK);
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
  removeProject();
  mkdirSync(PROJECT, { recursive: true });

  // Two generations, the second breaks job-versioned; then a third, which must change nothing.
  // With the tests of the engine: the copy the base holds is checked here.
  const options = { engineTests: true };
  const before = await generateInto(PROJECT, readFixtures("before"), undefined, options);
  const state = await generateInto(PROJECT, readFixtures("after"), before, options);
  const generated = snapshot(state);
  const again = snapshot(await generateInto(PROJECT, readFixtures("after"), state, options));
  const changed = [...again].filter(([path, content]) => generated.get(path) !== content);
  if (changed.length > 0 || again.size !== generated.size) {
    const paths = changed.map(([path]) => path).join(", ");
    throw new Error(`A generation of the same definition changed: ${paths}`);
  }

  // What the user writes by hand: a custom block, and the tests of the shop.
  mkdirSync(dirname(join(PROJECT, BLOCK)), { recursive: true });
  cpSync(join(FIXTURES, "send-invoice.ts"), join(PROJECT, BLOCK));
  cpSync(join(FIXTURES, "boutique.test.ts"), join(PROJECT, "apps/api/src/boutique.test.ts"));
  cpSync(join(FIXTURES, "shipping.test.ts"), join(PROJECT, "apps/shipping/src/shipping.test.ts"));
  moveToOwnPorts();

  // As the README of the project says.
  run("pnpm install");
  await checkBlock();
  run("pnpm bootstrap");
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
