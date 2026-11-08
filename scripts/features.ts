// The optional features of a project (ADR 0012):
//   pnpm features list
//   pnpm features add <name>
//   pnpm features delete <name> [--yes]
//   pnpm features update [version]
// The commands commit nothing: review the diff, then commit.
import { execSync } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import {
  describeVersion,
  fetchTemplate,
  git,
  readTree,
  resolveCommit,
} from "#scripts/features/git";
import { FEATURES } from "#scripts/features/manifest";
import {
  dependents,
  describeFeature,
  loadManifest,
  type MergeResult,
  mergeIntoProject,
  readState,
  removeFeatures,
  renderFormatted,
  type State,
  withRequirements,
  writeState,
} from "#scripts/features/project";

const root = join(import.meta.dirname, "..");

/**
 * What follows a change of the files: the packages (the lockfile follows them, even in CI, where
 * pnpm keeps it frozen), then the migration of a change of the schema, if there is one.
 */
function nextSteps(changed: string[], migration: string) {
  return [
    "pnpm install --no-frozen-lockfile",
    ...(changed.some((path) => path.startsWith("packages/db/src/"))
      ? [`pnpm --filter @repo/db db:generate --name ${migration}`]
      : []),
  ];
}

/**
 * Runs the steps in turn. One that fails says what is left: the files are changed already, and
 * template.json says so, so the same command would find nothing to do.
 */
function run(steps: string[]) {
  for (const [index, step] of steps.entries()) {
    try {
      execSync(step, { cwd: root, stdio: "inherit" });
    } catch (error) {
      console.error(
        ["Then run, in turn:", ...steps.slice(index).map((left) => `  ${left}`)].join("\n"),
      );
      throw error;
    }
  }
}

function projectState(): State {
  const state = readState(root);
  if (!state) {
    throw new Error(
      "No template.json: this is the template itself, or a project made before its features " +
        "(see docs/decisions/0012-fonctionnalites-optionnelles.md).",
    );
  }
  return state;
}

async function confirm(question: string) {
  if (!process.stdin.isTTY) {
    return false;
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes|o|oui)$/i.test((await prompt.question(`${question} [y/N] `)).trim());
  } finally {
    prompt.close();
  }
}

/** Reports a merge; without conflicts, installs, migrates and completes the .env files. */
function finish(result: MergeResult, migration: string) {
  console.log(`${result.changed.length} files changed.`);
  // The .env files, the infrastructure and the migrations, from the files just written.
  const steps = [...nextSteps(result.changed, migration), "pnpm bootstrap"];
  if (result.conflicts.length > 0) {
    console.log(
      [
        "Conflicts to resolve, as after a merge:",
        ...result.conflicts.map((path) => `  ${path}`),
        "Then run, in turn:",
        ...steps.map((step) => `  ${step}`),
      ].join("\n"),
    );
    process.exitCode = 1;
    return;
  }
  run(steps);
  console.log("Done: review the diff, run the full check, then commit.");
}

function list() {
  const state = readState(root);
  if (state) {
    // Fetched first: the tags of the template name its versions.
    let latest: string | undefined;
    try {
      fetchTemplate(root);
      latest = git(root, "rev-parse", "template/main");
    } catch {
      console.log("The template could not be reached: no news of its versions.");
    }
    console.log(`Template version: ${describeVersion(root, state.version)}`);
    if (latest && latest !== state.version) {
      console.log(`Latest version: ${describeVersion(root, latest)} (pnpm features update)`);
    }
  } else {
    console.log(
      "This is the template itself, or a project made before its features: no template.json.",
    );
  }
  for (const name of Object.keys(FEATURES)) {
    const installed = !state || state.features.includes(name);
    console.log(`  [${installed ? "x" : " "}] ${describeFeature(name)}`);
  }
}

async function add(name: string) {
  const state = projectState();
  // The feature as it is in the version of the project, which its other files come from.
  const tree = readTree(root, resolveCommit(root, state.version));
  const adding = [...withRequirements([name], (await loadManifest(tree)).FEATURES)].filter(
    (feature) => !state.features.includes(feature),
  );
  if (adding.length === 0) {
    console.log(`${name} is already there.`);
    return;
  }
  console.log(`Adding ${adding.join(", ")}.`);
  const installed = new Set(state.features);
  const result = mergeIntoProject(
    root,
    await renderFormatted(root, tree, installed),
    await renderFormatted(root, tree, new Set([...installed, ...adding])),
  );
  writeState(root, { ...state, features: [...installed, ...adding] });
  finish(result, `add_${adding.join("_")}`);
}

async function remove(name: string, yes: boolean) {
  const state = projectState();
  if (!state.features.includes(name)) {
    console.log(`${name} is not there.`);
    return;
  }
  const needing = dependents(name, state.features, FEATURES);
  if (needing.length > 0) {
    throw new Error(
      `Delete ${needing.join(" and ")} first: ${needing.length > 1 ? "they require" : "it requires"} ${name}.`,
    );
  }
  const feature = FEATURES[name]!;
  const tables = feature.paths.some((path) => path.startsWith("packages/db/src/tables/"));
  if (
    tables &&
    !yes &&
    !(await confirm(
      `The migration generated next drops the tables of ${name}, data included. Go on?`,
    ))
  ) {
    console.log("Nothing changed (pass --yes to skip this question).");
    return;
  }
  const installed = new Set(state.features.filter((other) => other !== name));
  const changed = removeFeatures(root, [name]);
  writeState(root, { ...state, features: [...installed] });
  run(nextSteps(changed, `remove_${name}`));
  console.log(`${changed.length} files changed or removed.`);
  for (const required of feature.requires) {
    if (installed.has(required) && dependents(required, installed, FEATURES).length === 0) {
      console.log(`Nothing needs ${required} any more: pnpm features delete ${required}.`);
    }
  }
  console.log("Its containers run until the next pnpm infra:up, or pnpm infra:down.");
  console.log("Done: review the diff, run the full check, then commit.");
}

async function update(revision: string) {
  const state = projectState();
  fetchTemplate(root);
  const target = resolveCommit(root, revision);
  if (target === state.version) {
    console.log(`Already at the version ${describeVersion(root, target)}.`);
    return;
  }
  console.log(`From ${describeVersion(root, state.version)} to ${describeVersion(root, target)}.`);
  const installed = new Set(state.features);
  const result = mergeIntoProject(
    root,
    await renderFormatted(root, readTree(root, resolveCommit(root, state.version)), installed),
    await renderFormatted(root, readTree(root, target), installed),
  );
  writeState(root, { ...state, version: target });
  finish(result, "update_template");
}

const USAGE = "Usage: pnpm features list | add <name> | delete <name> [--yes] | update [version]";

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { yes: { type: "boolean", default: false }, help: { type: "boolean" } },
  });
  const [command, argument] = positionals;
  if (values.help) {
    console.log(USAGE);
  } else if (command === "list") {
    list();
  } else if (command === "add" && argument) {
    await add(argument);
  } else if (command === "delete" && argument) {
    await remove(argument, values.yes);
  } else if (command === "update") {
    await update(argument ?? "template/main");
  } else {
    throw new Error(USAGE);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
