import { type FileMove, importPattern, importsAfterMove, readsImports } from "@repo/element-index";
import { MAX_REWRITES } from "@repo/schemas";

import { formatRepositoryFile, searchRepository } from "#src/api/generated/api";
import { readShown, settledFile } from "#src/components/new-element";
import { i18n } from "#src/i18n/i18n";

// The imports a file moved from the explorer breaks, named again at its new place (F-deplacer):
// the files that import it, found by a search of the branch, and its own imports, seen from its
// new folder. The API saves them with the move, all or none.

/** The longest text a search takes (`repositorySearchSchema`). */
const MAX_QUERY = 200;

/**
 * A move the editor refuses before it asks the tool, said as the tool's refusals are: the message
 * of an error with a status is what `errorMessage` says.
 */
export class MoveRefused extends Error {
  readonly status = 409;
}

/**
 * The code that may import the file moved: the files of the branch, as the editor shows them, with
 * a line where a quoted module ends with its name. Not `complete` when the search did not read
 * them all (too many lines, a file too large, out of time) or did not answer: the move goes on,
 * and the notice says that imports of the old path may be left.
 */
export async function importersOf(projectId: string, branch: string, move: FileMove) {
  const query = importPattern(move.from);
  if (query.length > MAX_QUERY) return { paths: [], complete: false };
  try {
    const found = await searchRepository(projectId, {
      branch,
      query,
      regex: true,
      caseSensitive: true,
      wholeWord: false,
    });
    return {
      paths: found.files
        .map((file) => file.path)
        .filter((path) => readsImports(path) && path !== move.from && path !== move.to),
      complete: !found.truncated && !found.partial && !found.timedOut,
    };
  } catch {
    return { paths: [], complete: false };
  }
}

/**
 * The text formatted as the project formats its files, as a new element is: a module named again
 * may now be too long for its line. One the formatter refuses keeps its text as it is.
 */
async function formatted(projectId: string, branch: string, path: string, text: string) {
  // The formatter takes TypeScript files only (`formatFileSchema`).
  if (!path.endsWith(".ts")) return text;
  try {
    return (await formatRepositoryFile(projectId, { branch, path, content: text })).content;
  } catch {
    return text;
  }
}

/**
 * The files among `paths` whose imports name the file moved, named again at its new place, each
 * from what it was read at; and how many imports that changes. Read once what their panes save
 * has landed: a save landing after the move would write over it.
 */
export async function importRewrites(
  projectId: string,
  branch: string,
  paths: readonly string[],
  move: FileMove,
) {
  const read = await Promise.all(
    paths.map(async (path) => ({ path, settled: await settledFile(projectId, branch, path) })),
  );
  const changed: { path: string; text: string; base: string; baseSha: string | null }[] = [];
  let imports = 0;
  for (const { path, settled } of read) {
    if ("failure" in settled) {
      throw new MoveRefused(i18n.t("editor:drafts.unsaved", { file: path }));
    }
    // A file a draft deletes, or no text: nothing to name again.
    if (!settled.shown) continue;
    const after = importsAfterMove(path, settled.shown.text, move);
    if (after.rewritten === 0) continue;
    imports += after.rewritten;
    const { base, baseSha } = settled.shown;
    changed.push({ path, text: after.text, base, baseSha });
  }
  if (changed.length > MAX_REWRITES) {
    throw new MoveRefused(
      i18n.t("editor:move.tooMany", { count: changed.length, most: MAX_REWRITES }),
    );
  }
  const rewrites = await Promise.all(
    changed.map(async ({ path, text, base, baseSha }) => ({
      path,
      content: await formatted(projectId, branch, path, text),
      base,
      baseSha,
    })),
  );
  return { rewrites, imports };
}

/**
 * The text of the file moved with its own imports seen from its new folder, and how many changed;
 * none when none did, or it is no code. Read when the move runs, after what its pane saves.
 */
export async function ownRewrite(projectId: string, branch: string, move: FileMove) {
  if (!readsImports(move.from)) return undefined;
  const shown = await readShown(projectId, branch, move.from);
  if (!shown) return undefined;
  const after = importsAfterMove(move.from, shown.text, move);
  if (after.rewritten === 0) return undefined;
  return {
    content: await formatted(projectId, branch, move.to, after.text),
    imports: after.rewritten,
  };
}
