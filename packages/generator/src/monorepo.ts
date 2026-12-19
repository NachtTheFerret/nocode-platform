import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { DEFAULT_PORT, type Documents } from "@repo/definition";

import {
  DefinitionError,
  type GeneratedApp,
  type GeneratedFile,
  generate,
  type Versions,
} from "./generate";
import { compareText } from "./names";
import { ALL_PIECES, filesWith, hasPath, type Piece } from "./pieces";

/** The files every monorepo starts from: the platform's base, not the owner's template. */
export const BASE = join(import.meta.dirname, "..", "base");

/** Renamed when written: in the base, they would apply to the platform itself. */
const RENAMED: Record<string, string> = {
  gitignore: ".gitignore",
  "oxlint-config.ts": "oxlint.config.ts",
};

/** `apps/api` of the base is the model of every app of the type `api`, copied to its folder. */
const MODEL = /^apps\/([^/]+)\/(.+)$/;

/** `Ma Boutique` → `ma-boutique`: what package.json and Docker accept as a name. */
export function projectName(title: string) {
  return title
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * What base/gitignore keeps out of git: a run or an install in base/ leaves them there, and a
 * project must not get them, a local .env least of all.
 */
const IGNORED = new Set([
  "node_modules",
  ".turbo",
  "dist",
  ".vitest",
  ".env",
  ".env.prod",
  "openapi.json",
  // What uv and Python leave in an app in Python (ADR 0032 of the tool).
  ".venv",
  "__pycache__",
  ".pytest_cache",
  ".ruff_cache",
]);

export function baseFiles(directory = BASE): string[] {
  return readdirSync(directory).flatMap((name) => {
    if (IGNORED.has(name)) {
      return [];
    }
    const path = join(directory, name);
    return statSync(path).isDirectory() ? baseFiles(path) : [path];
  });
}

/**
 * The tests of the engine, and what only they use (their config, their .env.example): they guard
 * the copy the base holds, so check-project runs them, but a project of a user leaves them out,
 * as it leaves out the engine's design.
 */
const ENGINE_TESTS =
  /^packages\/workflow\/(src\/(testing|robustness)\/|src\/[^/]+\.test\.ts$|vitest\.config\.ts$|turbo\.json$|\.env\.example$)/;
const ENGINE_PACKAGE = "packages/workflow/package.json";

type Manifest = Record<string, Record<string, string>>;

const sortedKeys = (record: Record<string, string>) =>
  Object.fromEntries(Object.entries(record).toSorted(([a], [b]) => compareText(a, b)));

/** The package of the engine, without what only its tests need. */
function withoutTests(content: string) {
  const engine = JSON.parse(content) as Manifest;
  delete engine.scripts!.test;
  for (const name of ["@repo/vitest-config", "vite", "vitest"]) {
    delete engine.devDependencies![name];
  }
  return `${JSON.stringify(engine, null, 2)}\n`;
}

/** An app imports the packages of the shared modules it uses. */
function withPackages(content: string, packages: string[]) {
  const app = JSON.parse(content) as Manifest;
  for (const name of packages) {
    app.dependencies![`@repo/${name}`] = "workspace:*";
  }
  app.dependencies = sortedKeys(app.dependencies!);
  return `${JSON.stringify(app, null, 2)}\n`;
}

const MIGRATED = `"@repo/db#db:migrate:test"`;

/**
 * What the tests of an app wait for, besides the migrations: those of the engine empty its
 * tables, and those of the other apps run workflows of the same names on the same database.
 */
export function testsAfter(file: string, content: string, tasks: [task: string, why: string][]) {
  if (tasks.length === 0) {
    return content;
  }
  if (!content.includes(`${MIGRATED}]`)) {
    throw new Error(`${file} no longer runs its tests after ${MIGRATED}`);
  }
  // The file takes comments: each task says why it is there, once for those that follow it for
  // the same reason.
  const after = tasks
    .map(
      ([task, why], index) => `${
        index > 0 && tasks[index - 1]![1] === why
          ? ""
          : `
// ${why}`
      }
${JSON.stringify(task)}`,
    )
    .join(",");
  return content.replace(`${MIGRATED}]`, `${MIGRATED},${after}]`);
}

export interface BaseOptions {
  /** Keeps the tests of the engine: for check-project only. */
  engineTests?: boolean;
  /**
   * Where the base is, when it is not next to this code: an app that bundles the generator ships
   * a copy of it.
   */
  base?: string;
}

/**
 * The files of an app, from the model of its type. `testedBefore`: the app whose tests run just
 * before its own.
 */
function appFiles(
  model: string,
  content: string,
  { app, packages }: GeneratedApp,
  testedBefore: string | undefined,
  engineTests: boolean,
) {
  const filled = content
    .replaceAll("{{APP_NAME}}", app.id)
    .replaceAll("{{APP_PORT}}", String(app.port ?? DEFAULT_PORT));
  const path = `apps/${app.id}/${model}`;
  if (model === "package.json") {
    return { path, content: withPackages(filled, packages) };
  }
  if (model === "turbo.jsonc") {
    const tasks: [task: string, why: string][] = [];
    if (engineTests) {
      tasks.push(["@repo/workflow#test", "The tests of the engine empty its tables."]);
    }
    if (testedBefore) {
      tasks.push([
        `${testedBefore}#test`,
        "The apps share the database of the tests: one after the other.",
      ]);
    }
    return { path, content: testsAfter(path, filled, tasks) };
  }
  return { path, content: filled };
}

/**
 * The base, with the names of the project put in, and the model of an app copied for each: the
 * share of the core and of the `pieces` the project has.
 */
export function baseOf(
  title: string,
  apps: GeneratedApp[],
  { engineTests = false, base = BASE }: BaseOptions = {},
  pieces: ReadonlySet<Piece> = ALL_PIECES,
): GeneratedFile[] {
  const name = projectName(title);
  const files = baseFiles(base).flatMap((path) => {
    const file = relative(base, path).replaceAll("\\", "/");
    if (!hasPath(file, pieces) || (!engineTests && ENGINE_TESTS.test(file))) {
      return [];
    }
    // A function, as a string would read the `$&` or the `$'` of a title as patterns.
    const content = readFileSync(path, "utf8")
      .replaceAll("{{PROJECT_NAME}}", name)
      .replaceAll("{{PROJECT_TITLE}}", () => title);
    const model = MODEL.exec(file);
    if (model) {
      const [, type, rest] = model;
      // Every app, whatever its type, shares the database of the tests: one after the other.
      return apps.flatMap((app, index) =>
        app.app.type === type
          ? [appFiles(rest!, content, app, apps[index - 1]?.app.id, engineTests)]
          : [],
      );
    }
    if (!engineTests && file === ENGINE_PACKAGE) {
      return [{ path: file, content: withoutTests(content) }];
    }
    return [{ path: RENAMED[file] ?? file, content }];
  });
  return filesWith(files, pieces);
}

/** The name of the project's folders and packages, or the refusal of a title that gives none. */
export function checkedName(title: string) {
  const name = projectName(title);
  if (!name) {
    throw new DefinitionError([
      {
        document: "project",
        path: "name",
        code: "invalid_name",
        message: "The name gives no name for the folders and packages: use letters or digits",
      },
    ]);
  }
  return name;
}

/**
 * The whole monorepo of a definition: the base, then the code of the definition. Nothing in it
 * comes from the template of the owner's own apps.
 */
export function generateMonorepo(documents: Documents, previous?: Versions, options?: BaseOptions) {
  const generation = generate(documents, previous);
  const title = (documents.project as { name: string }).name;
  const name = checkedName(title);
  const named = generation.apps.find(({ app }) => app.id === name);
  if (named) {
    throw new DefinitionError([
      {
        document: `apps/${named.app.id}`,
        path: "id",
        code: "same_name",
        message: `The project is named ${name} too: two packages would have one name`,
      },
    ]);
  }
  return {
    ...generation,
    files: [...baseOf(title, generation.apps, options), ...generation.files],
  };
}
