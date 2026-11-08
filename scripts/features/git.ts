// Git for the features: the `template` remote and its versions, and the trees of files of a
// version or of the working tree.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Tree } from "#scripts/features/render";

const TEMPLATE_REMOTE = "https://github.com/NachtTheFerret/template-monorepo.git";

export function git(root: string, ...args: string[]) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }).trim();
}

/** The output of git, or "" when it fails. */
function tryGit(root: string, ...args: string[]) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
}

/**
 * The `template` remote, added when missing. Its tags land under `template/`, never among those
 * of the project: no fetch of it follows them, the user's own included.
 */
export function ensureTemplateRemote(root: string) {
  if (!git(root, "remote").split(/\s+/).includes("template")) {
    git(root, "remote", "add", "template", TEMPLATE_REMOTE);
  }
  git(root, "config", "remote.template.tagOpt", "--no-tags");
}

export function fetchTemplate(root: string) {
  ensureTemplateRemote(root);
  git(
    root,
    "fetch",
    "--quiet",
    "--no-tags",
    "template",
    "+refs/heads/main:refs/remotes/template/main",
    "+refs/tags/*:refs/tags/template/*",
  );
}

/**
 * The commit `revision` names, fetching the template once if it is not known yet. A version of
 * the template, as `list` names it, comes before a tag of the project of the same name.
 */
export function resolveCommit(root: string, revision: string) {
  const resolve = () =>
    [`refs/tags/template/${revision}`, revision]
      .map((name) => tryGit(root, "rev-parse", "--verify", "--quiet", `${name}^{commit}`))
      .find(Boolean);
  let commit = resolve();
  if (!commit) {
    fetchTemplate(root);
    commit = resolve();
  }
  if (!commit) {
    throw new Error(`No commit of the template named ${revision}`);
  }
  return commit;
}

/** The version of the template whose files are those of `commit`, if there is one. */
export function templateVersionOf(root: string, commit: string) {
  const tree = git(root, "rev-parse", `${commit}^{tree}`);
  return git(root, "log", "--format=%H %T", "template/main")
    .split("\n")
    .map((line) => line.split(" "))
    .find(([, candidate]) => candidate === tree)?.[0];
}

/** A readable name for a version of the template: its tag, or the tag it follows. */
export function describeVersion(root: string, commit: string) {
  const described = tryGit(root, "describe", "--tags", "--match", "template/*", "--always", commit);
  // An annotated tag fetched under template/ is named as itself (v2.0.0), and described in the
  // long form even on its own commit: v2.0.0-0-g<commit>.
  return described.replace(/^template\//, "").replace(/-0-g[0-9a-f]+$/, "") || commit.slice(0, 7);
}

/** Of `paths`, those that the .gitignore files of the project ignore, tracked or not. */
export function ignoredPaths(root: string, paths: string[]) {
  if (paths.length === 0) {
    return [];
  }
  // Exits 1 when it ignores none: the output tells.
  const { stdout } = spawnSync("git", ["check-ignore", "--no-index", "--stdin", "-z"], {
    cwd: root,
    input: paths.join("\0"),
    encoding: "utf8",
  });
  return stdout.split("\0").filter(Boolean);
}

/** The files of a commit, as git holds them. */
export function readTree(root: string, commit: string): Tree {
  const entries = git(root, "ls-tree", "-r", "-z", commit)
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [meta, path] = entry.split("\t") as [string, string];
      const [, type, object] = meta.split(" ") as [string, string, string];
      return { type, object, path };
    })
    .filter((entry) => entry.type === "blob");
  // One process for every blob: <object> blob <size>\n<content>\n.
  const output = execFileSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input: entries.map((entry) => entry.object).join("\n") + "\n",
    maxBuffer: 1 << 30,
  });
  const tree: Tree = new Map();
  let offset = 0;
  for (const entry of entries) {
    const header = output.subarray(offset, output.indexOf(0x0a, offset)).toString("utf8");
    const size = Number(header.split(" ")[2]);
    const start = offset + Buffer.byteLength(header) + 1;
    tree.set(entry.path, output.subarray(start, start + size));
    offset = start + size + 1;
  }
  return tree;
}

/**
 * The files of the project that git tracks or would track, as they are on disk, and the .env
 * files next to its .env.example files: written from them, they hold their markers.
 */
export function readWorkingTree(root: string): Tree {
  const tree: Tree = new Map();
  for (const path of git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    .filter(Boolean)) {
    for (const file of path.endsWith(".env.example") ? [path, path.slice(0, -8)] : [path]) {
      if (existsSync(join(root, file))) {
        tree.set(file, readFileSync(join(root, file)));
      }
    }
  }
  return tree;
}
