import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";

/**
 * The git branch checked out where `folder` is, or one of its parents: the branch Local runs.
 * None when it is not in a repository, or not on a branch (a commit checked out).
 */
export async function branchOf(folder: string): Promise<string | null> {
  const head = await headOf(folder);
  return head === null ? null : (/^ref: refs\/heads\/(.+)$/.exec(head.head)?.[1] ?? null);
}

/**
 * The commit checked out where `folder` is, or one of its parents: what Local runs, read from the
 * files of git as it left them. None outside a repository, or on a branch with no commit yet.
 */
export async function commitOf(folder: string): Promise<string | null> {
  const found = await headOf(folder);
  if (found === null) return null;
  const ref = /^ref: (refs\/.+)$/.exec(found.head)?.[1];
  if (ref === undefined) return /^[0-9a-f]{40,64}$/.test(found.head) ? found.head : null;
  // The branches of a worktree are those of the repository: in its common git folder.
  const common = await readFile(join(found.gitDir, "commondir"), "utf8").then(
    (text) => resolve(found.gitDir, text.trim()),
    () => found.gitDir,
  );
  try {
    return (await readFile(join(common, ref), "utf8")).trim();
  } catch {
    // Packed by git gc: a line `<commit> <ref>` of packed-refs.
    const packed = await readFile(join(common, "packed-refs"), "utf8").catch(() => "");
    for (const line of packed.split("\n")) {
      const [commit, name] = line.trim().split(" ");
      if (name === ref && commit !== undefined && /^[0-9a-f]{40,64}$/.test(commit)) return commit;
    }
    return null;
  }
}

/** The git folder above `folder` and what its HEAD says, or none outside a repository. */
async function headOf(folder: string): Promise<{ gitDir: string; head: string } | null> {
  let current = resolve(folder);
  for (;;) {
    const dotGit = join(current, ".git");
    try {
      const found = await stat(dotGit);
      // A worktree: `.git` is a file that says where its git folder is.
      const gitDir = found.isFile()
        ? resolve(current, (await readFile(dotGit, "utf8")).replace(/^gitdir:\s*/, "").trim())
        : dotGit;
      return { gitDir, head: (await readFile(join(gitDir, "HEAD"), "utf8")).trim() };
    } catch {
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

/** The paths the console of the platform reads from a browser: the admin API, the routes. */
const READ_BY_THE_CONSOLE = /^\/(admin\/v1(\/|$)|docs-json$)/;

/**
 * In development only, the console of the platform reads Local from the browser: the
 * admin API answers a page of any site, as nothing answers without its key, sent as a header and
 * never as a cookie. Chrome asks first whether a page may reach this machine (local network
 * access): the answer says it may.
 */
export function localCors(request: IncomingMessage, response: ServerResponse, next: () => void) {
  const path = (request.url ?? "/").split("?")[0] ?? "/";
  if (!READ_BY_THE_CONSOLE.test(path) || request.headers.origin === undefined) {
    next();
    return;
  }
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Vary", "Origin");
  if (request.method === "OPTIONS") {
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE");
    response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
    response.setHeader("Access-Control-Max-Age", "600");
    if (request.headers["access-control-request-private-network"] === "true") {
      response.setHeader("Access-Control-Allow-Private-Network", "true");
    }
    response.statusCode = 204;
    response.end();
    return;
  }
  next();
}
