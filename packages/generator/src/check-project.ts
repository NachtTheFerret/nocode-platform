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

import type { Documents } from "@repo/definition";

import { blockDocument, type BlockDocument, blockFoldersOf, blockIds, importBlock } from "./blocks";
import { generateInto } from "./project";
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

/**
 * Generated files the user changes by hand between two generations: the first changes again
 * with the definition, a few lines from the edit; the second does not change.
 */
const HAND_EDITS = [
  {
    path: "apps/api/src/workflows/job-versioned.ts",
    before: "@Workflow({",
    note: "// Written by hand: a regeneration keeps it, with what the definition changed.",
    generated: "version: 2,",
  },
  {
    path: "apps/api/src/orders/orders.controller.ts",
    before: "@Controller()",
    note: "// Written by hand: a regeneration leaves this file alone.",
    generated: "@Controller()",
  },
];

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
  // Compose cannot read its file without the .env of `pnpm bootstrap`, and before it there is
  // no container: a run that failed earlier must not make the next one fail here.
  if (
    existsSync(join(PROJECT, "docker/compose.yaml")) &&
    existsSync(join(PROJECT, "docker/.env"))
  ) {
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

/** The boutique, the operations and the app shipping, as one definition. */
function readFixtures(versioned: "before" | "after"): Documents {
  const boutique = readDefinition(BOUTIQUE);
  // The operations have no project.json: the project is the boutique's.
  const operations = readDefinition(join(FIXTURES, "operations"));
  const issues = [...boutique.issues, ...operations.issues.filter((i) => i.document !== "project")];
  if (issues.length > 0) {
    throw new Error(`The fixtures cannot be read: ${JSON.stringify(issues)}`);
  }
  const fixture = (file: string): unknown => JSON.parse(readFileSync(join(FIXTURES, file), "utf8"));
  const both = (kind: Exclude<keyof Documents, "project">) => [
    ...boutique.documents[kind],
    ...operations.documents[kind],
  ];
  const before = fixture("job-versioned.before.json") as { id: string };
  return {
    project: boutique.documents.project,
    apps: [...both("apps"), fixture("shipping.json")],
    tables: both("tables"),
    events: both("events"),
    workflows: both("workflows").map((workflow) =>
      versioned === "before" && (workflow as { id: string }).id === before.id ? before : workflow,
    ),
    blocks: both("blocks"),
  };
}

function editByHand() {
  for (const { path, before, note } of HAND_EDITS) {
    const file = join(PROJECT, path);
    const content = readFileSync(file, "utf8");
    if (!content.includes(before)) {
      throw new Error(`${path} no longer has ${before}, where the edit by hand goes`);
    }
    writeFileSync(
      file,
      content.replace(
        before,
        `${note}
${before}`,
      ),
    );
  }
}

/** The edits by hand are still there, next to what the generation changed. */
function checkEditsKept() {
  for (const { path, note, generated } of HAND_EDITS) {
    const content = readFileSync(join(PROJECT, path), "utf8");
    if (!content.includes(note) || !content.includes(generated)) {
      throw new Error(`The regeneration lost the edit by hand of ${path}, or its own change`);
    }
  }
}

function noConflicts(conflicts: string[]) {
  if (conflicts.length > 0) {
    throw new Error(`The regeneration left conflicts: ${conflicts.join(", ")}`);
  }
}

/** What `blocks` reads of the block written by hand: found in its package, with its module. */
async function checkBlock(documents: Documents) {
  const [folder, ...others] = blockFoldersOf(PROJECT, documents).filter((candidate) =>
    blockIds(candidate.path).includes("send-invoice"),
  );
  if (!folder || others.length > 0) {
    throw new Error("The command blocks does not find send-invoice.ts once");
  }
  const read = blockDocument(
    "send-invoice",
    await importBlock(join(folder.path, "send-invoice.ts")),
    undefined,
    folder.module,
  );
  const expected = JSON.parse(
    readFileSync(join(BOUTIQUE, "blocks/send-invoice.json"), "utf8"),
  ) as BlockDocument;
  const shape = (document: BlockDocument) =>
    JSON.stringify([
      document.label,
      document.module,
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

  // Two generations, with edits by hand between them, and the second breaks job-versioned;
  // then a third, which must change nothing. With the tests of the engine: the copy the base
  // holds is checked here.
  const options = { engineTests: true };
  const before = await generateInto(PROJECT, readFixtures("before"), undefined, options);
  noConflicts(before.conflicts);
  editByHand();
  const after = await generateInto(PROJECT, readFixtures("after"), before.state, options);
  noConflicts(after.conflicts);
  checkEditsKept();
  const again = await generateInto(PROJECT, readFixtures("after"), after.state, options);
  if (
    again.changed.length > 0 ||
    JSON.stringify(again.state.files) !== JSON.stringify(after.state.files)
  ) {
    throw new Error(`A generation of the same definition changed: ${again.changed.join(", ")}`);
  }

  // What the user writes by hand: a custom block, and the tests of the shop.
  mkdirSync(dirname(join(PROJECT, BLOCK)), { recursive: true });
  cpSync(join(FIXTURES, "send-invoice.ts"), join(PROJECT, BLOCK));
  cpSync(join(FIXTURES, "boutique.test.ts"), join(PROJECT, "apps/api/src/boutique.test.ts"));
  cpSync(join(FIXTURES, "shipping.test.ts"), join(PROJECT, "apps/shipping/src/shipping.test.ts"));
  // The contract of the admin API as the platform reads it, against the real answers of each app.
  for (const app of ["api", "shipping"]) {
    cpSync(
      join(PLATFORM, "packages/schemas/src/admin.ts"),
      join(PROJECT, `apps/${app}/src/admin/contract.ts`),
    );
    cpSync(
      join(FIXTURES, "admin-contract.test.ts"),
      join(PROJECT, `apps/${app}/src/admin/contract.test.ts`),
    );
  }
  moveToOwnPorts();

  // As the README of the project says.
  run("pnpm install");
  await checkBlock(readFixtures("after"));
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
