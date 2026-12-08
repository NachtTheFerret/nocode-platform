import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";

/**
 * The git branch checked out where `folder` is, or one of its parents: the branch Local runs.
 * None when it is not in a repository, or not on a branch (a commit checked out).
 */
export async function branchOf(folder: string): Promise<string | null> {
  let current = resolve(folder);
  for (;;) {
    const dotGit = join(current, ".git");
    try {
      const found = await stat(dotGit);
      // A worktree: `.git` is a file that says where its git folder is.
      const gitDir = found.isFile()
        ? resolve(current, (await readFile(dotGit, "utf8")).replace(/^gitdir:\s*/, "").trim())
        : dotGit;
      const head = (await readFile(join(gitDir, "HEAD"), "utf8")).trim();
      return /^ref: refs\/heads\/(.+)$/.exec(head)?.[1] ?? null;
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
