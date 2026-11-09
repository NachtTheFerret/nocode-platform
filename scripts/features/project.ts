// The features of a project: template.json and what the features require; removing them in
// place; merging a rendering of the template into the project, as git merges a branch.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { git, ignoredPaths, readWorkingTree } from "#scripts/features/git";
import { ALL_FEATURES, type Feature, FEATURES } from "#scripts/features/manifest";
import { isText, renderTree, type Tree } from "#scripts/features/render";

/** The features of a project and the version of the template they come from. */
export interface State {
  version: string;
  features: string[];
}

const STATE_FILE = "template.json";

export function readState(root: string): State | undefined {
  const file = join(root, STATE_FILE);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as State) : undefined;
}

export function writeState(root: string, state: State) {
  const features = [...state.features].sort();
  writeFileSync(join(root, STATE_FILE), `${JSON.stringify({ ...state, features }, null, 2)}\n`);
  format(root, root, [STATE_FILE]);
}

/** `names` with the features they require, and those they require in turn. */
export function withRequirements(names: Iterable<string>, features: Record<string, Feature>) {
  const all = new Set<string>();
  const visit = (name: string) => {
    if (!Object.hasOwn(features, name)) {
      throw new Error(`Unknown feature: ${name}. Features: ${Object.keys(features).join(", ")}`);
    }
    if (!all.has(name)) {
      all.add(name);
      features[name]!.requires.forEach(visit);
    }
  };
  [...names].forEach(visit);
  return all;
}

/** The installed features that require `name`. */
export function dependents(
  name: string,
  installed: Iterable<string>,
  features: Record<string, Feature>,
) {
  return [...installed].filter((other) => features[other]?.requires.includes(name));
}

/** Whether deleting the feature drops tables of the project, and their data. */
export function hasTables(feature: Feature) {
  return (
    feature.ownsTables === true ||
    feature.paths.some((path) => path.startsWith("packages/db/src/tables/"))
  );
}

const NAME_WIDTH = Math.max(...Object.keys(FEATURES).map((name) => name.length));

/** A line of `pnpm features list` and of the question of the bootstrap. */
export function describeFeature(name: string) {
  const { description, requires } = FEATURES[name]!;
  const needs = requires.length > 0 ? ` (requires ${requires.join(", ")})` : "";
  return `${name.padEnd(NAME_WIDTH)} ${description}${needs}`;
}

function writeFile(root: string, path: string, content: Buffer) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** Removes a file or a folder, then the folders it leaves empty. */
function removeFile(root: string, path: string) {
  rmSync(join(root, path), { recursive: true, force: true });
  for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) {
    if (!existsSync(join(root, folder)) || readdirSync(join(root, folder)).length > 0) {
      break;
    }
    rmdirSync(join(root, folder));
  }
}

/** Runs the oxfmt of the project, which formats the files the way its checks expect. */
function format(root: string, cwd: string, paths: string[] = []) {
  const require = createRequire(join(root, "package.json"));
  const bin = join(dirname(require.resolve("oxfmt/package.json")), "bin", "oxfmt");
  execFileSync(process.execPath, [bin, "--no-error-on-unmatched-pattern", ...paths], {
    cwd,
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/**
 * Removes in place what the features `removed` bring: their folders, untracked files included,
 * their blocks (in the .env files too) and their dependencies. Returns the paths changed or
 * removed.
 */
export function removeFeatures(
  root: string,
  removed: string[],
  features: Record<string, Feature> = ALL_FEATURES,
) {
  const tree = readWorkingTree(root);
  const kept = new Set(Object.keys(features).filter((name) => !removed.includes(name)));
  const rendered = renderTree(tree, kept, features);
  for (const name of removed) {
    // Their node_modules, builds and .env files go with them.
    for (const owned of features[name]!.paths) {
      removeFile(root, owned);
    }
  }
  const changed: string[] = [];
  for (const [path, content] of tree) {
    const next = rendered.get(path);
    if (!next) {
      // Removed with the paths of its feature, just above.
      changed.push(path);
    } else if (!next.equals(content)) {
      writeFile(root, path, next);
      changed.push(path);
    }
  }
  const written = changed.filter((path) => existsSync(join(root, path)));
  if (written.length > 0) {
    format(root, root, written);
  }
  return changed;
}

/** The manifest of a tree of the template: the features of that version. */
export async function loadManifest(tree: Tree) {
  const content = tree.get("scripts/features/manifest.ts");
  if (!content) {
    throw new Error("This version of the template has no features");
  }
  const folder = mkdtempSync(join(tmpdir(), "template-manifest-"));
  try {
    const file = join(folder, "manifest.ts");
    writeFileSync(file, content);
    return (await import(pathToFileURL(file).href)) as typeof import("#scripts/features/manifest");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** `tree` rendered for `installed`, then formatted as the project formats its files. */
export async function renderFormatted(root: string, tree: Tree, installed: ReadonlySet<string>) {
  const rendered = renderTree(tree, installed, (await loadManifest(tree)).ALL_FEATURES);
  const folder = mkdtempSync(join(tmpdir(), "template-render-"));
  const links: string[] = [];
  try {
    for (const [path, content] of rendered) {
      writeFile(folder, path, content);
    }
    // The packages of the project, which oxfmt resolves: the stylesheet whose Tailwind classes
    // it sorts imports some.
    for (const workspace of new Set(["", ...[...rendered.keys()].map(workspaceOf)])) {
      const modules = join(root, workspace, "node_modules");
      if (existsSync(modules)) {
        const link = join(folder, workspace, "node_modules");
        symlinkSync(modules, link, "junction");
        links.push(link);
      }
    }
    format(root, folder);
    const formatted: Tree = new Map();
    for (const path of rendered.keys()) {
      formatted.set(path, readFileSync(join(folder, path)));
    }
    return formatted;
  } finally {
    // Unlinked first, so that removing the folder never reaches the packages of the project.
    links.forEach((link) => unlinkSync(link));
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The workspace folder of a path, such as apps/web, or "" at the root. */
function workspaceOf(path: string) {
  const match = /^((?:apps|packages|tooling)\/[^/]+)\//.exec(path);
  return match ? match[1]! : "";
}

/** Files of the project that the template never writes. */
const PROJECT_FILES = new Set([STATE_FILE, "pnpm-lock.yaml"]);

export interface MergeResult {
  changed: string[];
  conflicts: string[];
}

/** Whether the project has a folder where the template has a file, or a file on its way. */
function kindChange(root: string, path: string) {
  const file = join(root, path);
  if (existsSync(file) && statSync(file).isDirectory()) {
    return "a folder here where the template has a file";
  }
  for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) {
    const folder = join(root, parent);
    if (existsSync(folder) && !statSync(folder).isDirectory()) {
      return "a file here where the template has a folder";
    }
  }
  return undefined;
}

/**
 * Brings into the project the changes from `base` to `target`, two renderings of the template:
 * where the project changed a file too, git merges the two changes, and leaves conflict markers
 * where they touch the same lines. A file the project removed stays removed.
 */
export function mergeIntoProject(root: string, base: Tree, target: Tree): MergeResult {
  const result: MergeResult = { changed: [], conflicts: [] };
  // Gone from the template, still in the project; whether the project changed them.
  const dropped: { path: string; changed: boolean }[] = [];
  // Where the project has a file in the way of a folder of the template, or the other way round.
  const blocked: string[] = [];
  const paths = new Set([...base.keys(), ...target.keys()]);
  for (const path of [...paths].sort()) {
    const before = base.get(path);
    const after = target.get(path);
    if (PROJECT_FILES.has(path) || (before && after && before.equals(after))) {
      continue;
    }
    const file = join(root, path);
    // Once the files gone from the template are, below: what is in the way may be one of them.
    if (kindChange(root, path)) {
      blocked.push(path);
      continue;
    }
    const current = existsSync(file) ? readFileSync(file) : undefined;
    if (current && after && current.equals(after)) {
      continue;
    }
    if (!after) {
      if (current) {
        dropped.push({ path, changed: !before || !current.equals(before) });
      }
      continue;
    }
    if (!current) {
      if (before) {
        result.conflicts.push(`${path} (removed here, changed in the template)`);
      } else {
        writeFile(root, path, after);
        result.changed.push(path);
      }
      continue;
    }
    if (before && current.equals(before)) {
      writeFile(root, path, after);
      result.changed.push(path);
      continue;
    }
    if (!isText(current) || !isText(after)) {
      result.conflicts.push(`${path} (binary: changed here and in the template)`);
      continue;
    }
    const merged = mergeFile(current, before ?? Buffer.alloc(0), after);
    writeFile(root, path, merged.content);
    result.changed.push(path);
    if (merged.conflicts) {
      result.conflicts.push(path);
    }
  }
  // After the loop, which may have written the new .gitignore of the template. A dropped file it
  // now ignores is generated (the route tree of the SPA): it leaves the index whatever the
  // project made of it, as the checks generate it again. Any other dropped file is deleted,
  // unless the project changed it. Every change stays in the files, for the project to commit.
  const generated = new Set(
    ignoredPaths(
      root,
      dropped.map(({ path }) => path),
    ),
  );
  for (const { path, changed } of dropped) {
    if (generated.has(path)) {
      result.changed.push(path);
    } else if (changed) {
      result.conflicts.push(`${path} (changed here, removed from the template)`);
    } else {
      removeFile(root, path);
      result.changed.push(path);
    }
  }
  if (generated.size > 0) {
    git(root, "rm", "--cached", "--quiet", "--ignore-unmatch", "--", ...generated);
  }
  // A file or folder of the project still in the way is the project's to sort out.
  for (const path of blocked) {
    const kind = kindChange(root, path);
    const after = target.get(path);
    if (kind) {
      result.conflicts.push(`${path} (${kind})`);
    } else if (after) {
      writeFile(root, path, after);
      result.changed.push(path);
    }
  }
  return result;
}

/** A three-way merge of one file, by git. */
export function mergeFile(current: Buffer, base: Buffer, target: Buffer) {
  const folder = mkdtempSync(join(tmpdir(), "template-merge-"));
  try {
    const files = { current, base, target };
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(folder, name), content);
    }
    const merge = spawnSync(
      "git",
      [
        "merge-file",
        "-p",
        "-L",
        "project",
        "-L",
        "base",
        "-L",
        "template",
        "current",
        "base",
        "target",
      ],
      { cwd: folder, maxBuffer: 1 << 28 },
    );
    // The exit status counts the conflicts, up to 127; an error gives 255.
    if (merge.status === null || merge.status > 127) {
      throw new Error(`git merge-file failed: ${merge.stderr.toString("utf8")}`);
    }
    return { content: merge.stdout, conflicts: merge.status > 0 };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
