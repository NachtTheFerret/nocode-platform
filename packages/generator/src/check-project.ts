// pnpm --filter @repo/generator check-project [--keep]
//
// Generates the whole monorepo of the test definitions, in a folder next to the platform, and
// runs it as its user would: install, bootstrap, then the full check with the tests of fixtures/.
// Before it, the small projects (ADR 0025): the core alone, then the core and the database.
// Two APIs: the boutique, and shipping, which serves orders/shipping and shares with it events
// and a block through packages.
// Nothing of it touches the platform: the project has its own containers, on ports of its own.
// One check at a time on the machine, whatever the checkout of the platform it runs from.
import { execFileSync, execSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { Documents } from "@repo/definition";

import { blockDocument, type BlockDocument, blockFilesOf, importBlock } from "./blocks";
import { projectName } from "./monorepo";
import type { Piece } from "./pieces";
import { generateInto } from "./project";
import { readDefinition } from "./read";
import { projectFiles } from "./starter";

const PLATFORM = resolve(import.meta.dirname, "../../..");
const FIXTURES = resolve(import.meta.dirname, "../fixtures");
const BOUTIQUE = resolve(PLATFORM, "packages/definition/src/fixtures/boutique");
const PROJECT = resolve(PLATFORM, "..", "nocode-check-project");
/** The small projects, one after the other: a Docker project of their own, on the same ports. */
const SMALL = resolve(PLATFORM, "..", "nocode-check-small");
const SMALL_TITLE = "Nocode check small";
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
    path: "apps/api/src/workflows/job-versioned.workflow.ts",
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

/**
 * The check stops before it touches anything: what it would use is another check's, or Docker
 * cannot tell.
 */
class Refusal extends Error {}

type Owner = { pid: number; project: string; since: string };

function readOwner(path: string): Owner | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Owner;
  } catch {
    // Not written yet, or by a check stopped halfway through.
    return undefined;
  }
}

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // The process is there, run by another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Every checkout of the platform generates the same project: the same Docker project, the same
 * volumes and the same ports. A folder in the temporary folder of the machine, as making one
 * either succeeds or fails, with who holds it. A check that was killed holds it no longer.
 * Returns what releases it.
 */
function lock(name: string) {
  const path = join(tmpdir(), `nocode-check-project-${name}.lock`);
  const ownerFile = join(path, "owner.json");
  for (let attempt = 0; ; attempt++) {
    try {
      mkdirSync(path);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      const owner = readOwner(ownerFile);
      if (attempt === 0 && owner && !running(owner.pid)) {
        rmSync(path, { recursive: true, force: true });
        continue;
      }
      const holder = owner
        ? `process ${owner.pid}, for ${owner.project}, since ${owner.since}`
        : "a check that has not said who it is";
      throw new Refusal(
        `Another check-project runs on this machine (${holder}): wait for its end. ` +
          `If none runs, remove ${path}.`,
      );
    }
  }
  const owner: Owner = { pid: process.pid, project: PROJECT, since: new Date().toISOString() };
  writeFileSync(ownerFile, `${JSON.stringify(owner)}\n`);
  return () => rmSync(path, { recursive: true, force: true });
}

/** `dir` is the folder of the project or a folder in it. */
function inProject(dir: string, project: string) {
  const path = relative(project, dir);
  return path === "" || (!isAbsolute(path) && path.split(sep)[0] !== "..");
}

/**
 * The containers of the Docker project that another checkout left, kept for a look or with
 * --keep: the check would take them over, and its `down -v` would remove them with their
 * volumes. They are left alone.
 */
function refuseOthersContainers(name: string, project = PROJECT) {
  let listed: string;
  try {
    listed = execFileSync(
      "docker",
      [
        "ps",
        "--all",
        "--filter",
        `label=com.docker.compose.project=${name}`,
        "--format",
        '{{.Names}}\t{{.Label "com.docker.compose.project.working_dir"}}',
      ],
      // A Docker that is starting or stuck does not answer at all: the check would wait forever,
      // holding the lock.
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 },
    );
  } catch (error) {
    throw new Refusal(
      `Docker does not answer, which the project needs: ${(error as Error).message.trim()}`,
    );
  }
  const others = listed
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [container = "", dir = ""] = line.split("\t");
      return { container, dir };
    })
    .filter(({ dir }) => dir === "" || !inProject(dir, project));
  if (others.length > 0) {
    const where = [...new Set(others.map(({ dir }) => dir || "an unknown folder"))].join(", ");
    throw new Refusal(
      `The Docker project ${name} belongs to another checkout (${where}): ` +
        `${others.map(({ container }) => container).join(", ")}. Run check-project there, ` +
        `which removes them, or remove them with docker compose -p ${name} down -v.`,
    );
  }
}

/** Its containers, then the folder: removed without following the links of node_modules. */
function removeProject(project = PROJECT) {
  if (!existsSync(project)) {
    return;
  }
  // Compose cannot read its file without the .env of `pnpm bootstrap`, and before it there is
  // no container: a run that failed earlier must not make the next one fail here.
  if (
    existsSync(join(project, "docker/compose.yaml")) &&
    existsSync(join(project, "docker/.env"))
  ) {
    run("docker compose -f docker/compose.yaml down -v --remove-orphans", project);
  }
  if (process.platform === "win32") {
    execSync(`cmd /c rmdir /s /q "${project}"`, { stdio: "inherit" });
  } else {
    execSync(`rm -rf "${project}"`, { stdio: "inherit" });
  }
}

/** docker/compose.yaml and every .env.example: where the ports are written. */
function portFiles(project: string) {
  const folders = [
    "docker",
    ...["apps", "packages"].flatMap((parent) =>
      (existsSync(join(project, parent)) ? readdirSync(join(project, parent)) : []).map(
        (name) => `${parent}/${name}`,
      ),
    ),
  ];
  return [
    "docker/compose.yaml",
    ...folders
      .map((folder) => `${folder}/.env.example`)
      .filter((file) => existsSync(join(project, file))),
  ];
}

function moveToOwnPorts(project = PROJECT) {
  for (const file of portFiles(project)) {
    const path = join(project, file);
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
  const [found, ...others] = blockFilesOf(PROJECT, documents).filter(
    (file) => file.id === "send-invoice",
  );
  if (!found || others.length > 0) {
    throw new Error("The command blocks does not find send-invoice.ts once");
  }
  const read = blockDocument(
    "send-invoice",
    await importBlock(join(found.folder, "send-invoice.ts")),
    undefined,
    found.module,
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
  // The name of the Docker project, as the generator writes it in docker/compose.yaml.
  const name = projectName((readFixtures("after").project as { name: string }).name);
  const release = lock(name);
  try {
    refuseOthersContainers(name);
    refuseOthersContainers(projectName(SMALL_TITLE), SMALL);
    await checkSmall([]);
    await checkSmall(["database"]);
    await check(keep);
  } finally {
    release();
  }
}

/** A table as the editor of the tool writes the first one, which brings the database. */
const FIRST_TABLE = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const notesTable = snakeCase.table("notes", {
  id: uuid().primaryKey().defaultRandom(),
  content: text().notNull(),
});
`;

/** A project with no application, as its user would run it: its own check passes. */
async function checkSmall(pieces: Piece[]) {
  console.log(`\nA project with ${pieces.join(", ") || "no piece"}.`);
  removeProject(SMALL);
  for (const { path, content } of await projectFiles(SMALL_TITLE, { pieces })) {
    const file = join(SMALL, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  if (pieces.includes("database")) {
    mkdirSync(join(SMALL, "packages/db/src/tables"), { recursive: true });
    writeFileSync(join(SMALL, "packages/db/src/tables/notes.table.ts"), FIRST_TABLE);
    writeFileSync(
      join(SMALL, "packages/db/src/schema.ts"),
      'export * from "./tables/notes.table";\n',
    );
    moveToOwnPorts(SMALL);
  }
  run("pnpm install", SMALL);
  if (pieces.includes("database")) {
    run("pnpm bootstrap", SMALL);
  }
  run("pnpm format:check", SMALL);
  run("pnpm turbo run lint typecheck test build", SMALL);
  removeProject(SMALL);
}

async function check(keep: boolean) {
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
    // The contract says its refusals through this module: here their keys are enough.
    writeFileSync(
      join(PROJECT, `apps/${app}/src/admin/say.ts`),
      "export const say = (key: string, _values?: Record<string, unknown>) => key;\n",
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
  // A refusal touched nothing: what is there is not this check's.
  if (!(error instanceof Refusal)) {
    console.error(
      `\nKept for a look: ${PROJECT} or ${SMALL}. The next check-project removes them.`,
    );
  }
  process.exitCode = 1;
}
