import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * Where the projects live when WORKSPACES_DIR says nothing: `~/.nocode-platform/workspaces`, out
 * of any repository, as /data is in the image. Inside a repository, its .gitignore would hide the
 * files of the projects from their own tools: their oxlint finds no file to lint. One per user, as
 * the database of dev, which the checkouts of the platform share.
 *
 * Not in AppData on Windows: a process a packaged app starts (the Claude app, say) writes there
 * into a folder of that app's, which the same executor started from a terminal never sees.
 */
export function defaultWorkspacesDir(home: string = homedir()) {
  return join(home, ".nocode-platform", "workspaces");
}

/** The repository a folder is in: the nearest folder up that holds a `.git`, if any. */
export function repositoryAround(folder: string): string | undefined {
  let current = resolve(folder);
  for (;;) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}
