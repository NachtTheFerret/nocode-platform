// Turns a fresh copy of the template into a project:
//   pnpm bootstrap [name] [--features files,images | all | none] [--template-version <commit>]
// On a fresh copy, the features not kept are removed (ADR 0012). Every run names the project,
// completes the .env files, starts the infrastructure and migrates.
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs, parseEnv } from "node:util";

import {
  ensureTemplateRemote,
  fetchTemplate,
  git,
  resolveCommit,
  templateVersionOf,
} from "#scripts/features/git";
import { ALL_FEATURES, FEATURES } from "#scripts/features/manifest";
import {
  describeFeature,
  readState,
  removeFeatures,
  withRequirements,
  writeState,
} from "#scripts/features/project";
import { parseMarker } from "#scripts/features/render";

const TEMPLATE_NAME = "template-monorepo";

/** The folders whose .env the script writes: those with a .env.example, generated apps too. */
export function envDirs(root: string) {
  const workspaces = ["apps", "packages"].flatMap((parent) =>
    readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`)
      .sort(),
  );
  return ["docker", ...workspaces].filter((dir) => existsSync(join(root, dir, ".env.example")));
}

/**
 * The name given, or else: the folder name for a fresh copy of the template, the current name
 * for a project bootstrapped before (a clone or a worktree elsewhere keeps it). Lowercase
 * letters, digits and dashes, as Docker wants.
 */
export function projectName(given: string | undefined, current: string, folder: string) {
  return (given ?? (current === TEMPLATE_NAME ? folder : current))
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * The features to keep: a comma-separated list, `all` or `none`, with the features they require.
 * Without an answer, all of them.
 */
export function parseFeatures(answer = "") {
  const choice = answer.trim().toLowerCase();
  if (choice === "" || choice === "all") {
    return new Set(Object.keys(FEATURES));
  }
  if (choice === "none") {
    return new Set<string>();
  }
  return withRequirements(
    choice
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
    FEATURES,
  );
}

/**
 * An existing .env with the variables of `env`, its example filled in, that it lacks. They keep
 * their feature markers, so that deleting the feature takes them away again.
 */
export function completeEnv(existing: string, env: string) {
  const present = parseEnv(existing);
  const missing: string[] = [];
  const added: string[] = [];
  for (const line of env.split("\n")) {
    const key = /^([A-Z0-9_]+)=/.exec(line)?.[1];
    const marker = parseMarker(line);
    const last = added.length > 0 ? parseMarker(added.at(-1)!) : undefined;
    if (marker?.end && last && !last.end && last.name === marker.name) {
      // A block with nothing missing.
      added.pop();
    } else if (marker || (key !== undefined && !(key in present))) {
      added.push(line);
      if (key !== undefined) {
        missing.push(key);
      }
    }
  }
  return { missing, text: `${existing.trimEnd()}\n${added.join("\n")}\n` };
}

async function askFeatures() {
  console.log("Optional features:");
  for (const name of Object.keys(FEATURES)) {
    console.log(`  ${describeFeature(name)}`);
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await prompt.question("Features to keep, comma-separated (Enter: all; none): ");
  } finally {
    prompt.close();
  }
}

/** A copy made by "Use this template": one commit, not shallow, never bootstrapped. */
function isFreshCopy(root: string) {
  return (
    git(root, "rev-parse", "--is-shallow-repository") === "false" &&
    git(root, "rev-list", "--count", "HEAD") === "1"
  );
}

async function bootstrap() {
  const root = join(import.meta.dirname, "..");
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      features: { type: "string" },
      "template-version": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: pnpm bootstrap [name] [--features <list> | all | none] [--template-version <commit>]",
    );
    return;
  }

  function run(command: string) {
    execSync(command, { cwd: root, stdio: "inherit" });
  }

  function edit(path: string, change: (text: string) => string) {
    const file = join(root, path);
    writeFileSync(file, change(readFileSync(file, "utf8")));
  }

  const currentName = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name as string;
  const name = projectName(positionals[0], currentName, basename(root));
  if (!name) {
    throw new Error("The project name needs a letter or a digit.");
  }

  // A fresh copy keeps the features chosen; the template itself, its clones and the projects
  // set up before keep theirs.
  const templateVersion = values["template-version"];
  const chosen = values.features !== undefined || templateVersion !== undefined;
  const state = readState(root);
  if (chosen && state) {
    throw new Error(
      "This project has its features already (template.json): pnpm features add | delete | update.",
    );
  }
  const setUp = !state && (chosen || isFreshCopy(root));
  if (!state && !setUp) {
    console.log(
      "No template.json, and not a fresh copy of the template (one commit, not shallow): the " +
        "features stay as they are. To choose them: pnpm bootstrap --features <list> " +
        "--template-version <commit>.",
    );
  }

  // Remote to take the features and the improvements of the template from.
  ensureTemplateRemote(root);
  if (setUp) {
    let version: string | undefined;
    if (templateVersion) {
      version = resolveCommit(root, templateVersion);
    } else {
      fetchTemplate(root);
      version = templateVersionOf(root, "HEAD");
    }
    if (!version) {
      throw new Error(
        "This copy matches no version of the template: pass --template-version <commit>.",
      );
    }
    if (values.features === undefined && !process.stdin.isTTY) {
      console.log("No terminal to ask in: every feature is kept (pass --features to choose).");
    }
    const features = parseFeatures(
      values.features ?? (process.stdin.isTTY ? await askFeatures() : undefined),
    );
    console.log(`Features: ${[...features].sort().join(", ") || "none"}`);
    removeFeatures(
      root,
      Object.keys(ALL_FEATURES).filter((feature) => !features.has(feature)),
    );
    writeState(root, { version, features: [...features] });
  }

  // Project name: root package and Docker projects.
  edit("package.json", (text) => text.replace(/"name": "[^"]+"/, `"name": "${name}"`));
  edit("docker/compose.yaml", (text) => text.replace(/^name: .+$/m, `name: ${name}`));
  edit("docker-compose.prod.yml", (text) => text.replace(/^name: .+$/m, `name: ${name}-prod`));

  // .env files. An existing docker/.env keeps its values: the database volume was
  // initialized with them.
  const dockerEnv = join(root, "docker", ".env");
  const known = existsSync(dockerEnv) ? parseEnv(readFileSync(dockerEnv, "utf8")) : {};
  const secret = () => randomBytes(24).toString("hex");
  const db = known.APP_DB ?? name.replaceAll("-", "_");
  const rw = known.APP_RW_PASSWORD ?? secret();
  const ro = known.APP_RO_PASSWORD ?? secret();
  const postgres = known.POSTGRES_PASSWORD ?? secret();
  // feature:files
  const s3Key = known.S3_ACCESS_KEY_ID ?? `${name}-${randomBytes(4).toString("hex")}`;
  const s3Secret = known.S3_SECRET_ACCESS_KEY ?? secret();
  // end feature:files
  const generated: [RegExp, string][] = [
    [/^POSTGRES_PASSWORD=.*$/m, `POSTGRES_PASSWORD=${postgres}`],
    [/^APP_RW_PASSWORD=.*$/m, `APP_RW_PASSWORD=${rw}`],
    [/^APP_RO_PASSWORD=.*$/m, `APP_RO_PASSWORD=${ro}`],
    [/^APP_DB=.*$/m, `APP_DB=${db}`],
    // feature:files
    [/^S3_ACCESS_KEY_ID=.*$/m, `S3_ACCESS_KEY_ID=${s3Key}`],
    [/^S3_SECRET_ACCESS_KEY=.*$/m, `S3_SECRET_ACCESS_KEY=${s3Secret}`],
    // end feature:files
    // feature:auth
    [/^APP_NAME=.*$/m, `APP_NAME=${name}`],
    [/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${secret()}`],
    // end feature:auth
    [/\/\/app_rw:[^@]*@([^/]+)\/app$/gm, `//app_rw:${rw}@$1/${db}`],
    [/\/\/app_ro:[^@]*@([^/]+)\/app$/gm, `//app_ro:${ro}@$1/${db}`],
  ];

  for (const dir of envDirs(root)) {
    const target = join(root, dir, ".env");
    const env = generated.reduce(
      (text, [pattern, value]) => text.replace(pattern, value),
      readFileSync(join(root, dir, ".env.example"), "utf8"),
    );
    if (!existsSync(target)) {
      writeFileSync(target, env);
      console.log(`Created ${dir}/.env`);
      continue;
    }
    // Keep the existing values; add the variables the template or a feature introduced since.
    const { missing, text } = completeEnv(readFileSync(target, "utf8"), env);
    if (missing.length === 0) {
      console.log(`Kept ${dir}/.env`);
      continue;
    }
    writeFileSync(target, text);
    console.log(`Completed ${dir}/.env: ${missing.join(", ")}`);
  }

  // Those of the template went with it, those of the project are still to generate: just set
  // up, or stopped before by an error, which a run again picks up here.
  const migrations = join(root, "packages", "db", "migrations");
  if (!existsSync(migrations)) {
    // The packages of the features removed go from the lockfile, which pnpm keeps frozen in CI.
    // A new project has no database deployed: its migrations start from its own schema.
    run("pnpm install --no-frozen-lockfile");
    run("pnpm --filter @repo/db db:generate --name init");
    // Without a table, drizzle-kit writes nothing; the API still applies the folder at startup,
    // and git keeps a folder only with a file in it.
    if (!existsSync(migrations) || readdirSync(migrations).length === 0) {
      mkdirSync(migrations, { recursive: true });
      writeFileSync(
        join(migrations, "README.md"),
        "Migrations du projet, écrites par `pnpm --filter @repo/db db:generate`.\n",
      );
    }
  }

  run("pnpm infra:up");
  // On a volume older than the database of the tests, the script was never run.
  run(
    "docker compose -f docker/compose.yaml exec -T postgres /docker-entrypoint-initdb.d/02-test-database.sh",
  );
  run("pnpm --filter @repo/db db:migrate");
  run("pnpm --filter @repo/db db:migrate:test");

  console.log(`\n${name} is ready: pnpm turbo run dev.`);
  // feature:bot
  // Checked at run time: the bootstrap that removes the bot runs this line too.
  if (existsSync(join(root, "apps", "bot"))) {
    console.log("For the bot, set DISCORD_TOKEN in apps/bot/.env.");
  }
  // end feature:bot
}

// Imported by its tests, it does nothing.
if (import.meta.main) {
  try {
    await bootstrap();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
