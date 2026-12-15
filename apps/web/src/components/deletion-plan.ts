import {
  afterDeletion,
  type DeletedFile,
  deletedFile,
  importPattern,
  readsImports,
  SCHEMA_PATH,
} from "@repo/element-index";
import { MAX_REWRITES } from "@repo/schemas";

import { formatRepositoryFile, searchRepository } from "#src/api/generated/api";
import { readShown, settledFile } from "#src/components/new-element";
import { i18n } from "#src/i18n/i18n";

// What deleting a file from the explorer does to the other files of the branch (the owner's ask
// of 2026-12-09), read when « Supprimer » is asked: what creating its element wrote in them, taken
// out and saved with the deletion, all or none; what still names it, said for the person to see.
// The files are found as a move finds those that import it, by a search of the branch. A file it
// leaves with nothing of its own, a controller it took the last route from, is deleted with it,
// and what lists that file in turn (first pass of the staging test of 2026-12-13).

/** The longest text a search takes (`repositorySearchSchema`). */
const MAX_QUERY = 200;

/** A line that still names the file deleted, from 1, with its text. */
export interface Mention {
  line: number;
  text: string;
}

/** What deleting a file does, as {@link deletionPlan} reads it. */
export interface DeletionPlan {
  /** The files that listed it, without it, formatted: saved with the deletion. */
  rewrites: {
    path: string;
    content: string;
    base: string;
    baseSha: string | null;
    /** What is taken out of it, in words. */
    undone: string[];
  }[];
  /**
   * The files it leaves with nothing of their own, deleted with it: a controller it took the last
   * route from. What is taken out of each, in words.
   */
  deletes: { path: string; undone: string[] }[];
  /** The files that still name it, or one deleted with it, and where. */
  mentions: { path: string; lines: Mention[] }[];
  /** Whether the search read every file of the branch. */
  complete: boolean;
  /** Whether it is a table the schema exports: the next commit's migration drops it. */
  dropsTable: boolean;
}

/**
 * The files a search of the branch finds for `query`, a regular expression, and whether it read
 * them all. One that does not answer finds none, and is not complete.
 */
async function found(projectId: string, branch: string, query: string) {
  if (query.length > MAX_QUERY) return { paths: [], complete: false };
  try {
    const result = await searchRepository(projectId, {
      branch,
      query,
      regex: true,
      caseSensitive: true,
      wholeWord: false,
    });
    return {
      paths: result.files.map((file) => file.path),
      complete: !result.truncated && !result.partial && !result.timedOut,
    };
  } catch {
    return { paths: [], complete: false };
  }
}

/**
 * The text formatted as the project formats its files, as a creation's is. One the formatter
 * refuses keeps its text as it is.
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

/** A file whose draft waits to be saved again: nothing is deleted before. */
export class DeletionWaits extends Error {}

/** A file that lists one deleted, read once, with its text as the deletions so far leave it. */
interface Lister {
  /** Its text when read, and what it was read at; null for a file a draft deletes. */
  shown: { text: string; base: string; baseSha: string | null } | null;
  text: string;
  undone: string[];
  /** The files deleted it was found for: the lines that still name them are said. */
  of: DeletedFile[];
}

/**
 * The files of the branch that may list `deleted`: those that import it (by a search for its name
 * in quotes), or read its names through a module that exports them too (a table through
 * `@repo/db`).
 */
async function listersOf(projectId: string, branch: string, deleted: DeletedFile) {
  const searches = [found(projectId, branch, importPattern(deleted.path))];
  if (deleted.via.length > 0 && deleted.names.length > 0) {
    // Its names as words: they are names of code, which a regular expression reads as they are.
    searches.push(found(projectId, branch, `\\b(?:${deleted.names.join("|")})\\b`));
  }
  const results = await Promise.all(searches);
  return {
    paths: [...new Set(results.flatMap((result) => result.paths))]
      .filter((candidate) => candidate !== deleted.path && readsImports(candidate))
      .toSorted(),
    complete: results.every((result) => result.complete),
  };
}

/**
 * What deleting `path` does to the other files of the branch, as the editor shows them: the files
 * that list it, each read once what its pane saves has landed, and what taking it out of them
 * leaves with nothing of its own, deleted with it in turn.
 */
export async function deletionPlan(
  projectId: string,
  branch: string,
  path: string,
): Promise<DeletionPlan> {
  const own = await readShown(projectId, branch, path);
  const queue = [deletedFile(path, own?.text)];
  const gone = new Set([path]);
  const listers = new Map<string, Lister>();
  const deletes: DeletionPlan["deletes"] = [];
  let complete = true;
  for (let deleted = queue.shift(); deleted; deleted = queue.shift()) {
    const search = await listersOf(projectId, branch, deleted);
    complete &&= search.complete;
    const paths = search.paths.filter((candidate) => !gone.has(candidate));
    const unread = paths.filter((candidate) => !listers.has(candidate));
    const read = await Promise.all(
      unread.map(async (candidate) => ({
        path: candidate,
        settled: await settledFile(projectId, branch, candidate),
      })),
    );
    for (const { path: file, settled } of read) {
      if ("failure" in settled) {
        throw new DeletionWaits(i18n.t("editor:drafts.unsaved", { file }));
      }
      const shown = settled.shown;
      listers.set(file, { shown, text: shown?.text ?? "", undone: [], of: [] });
    }
    for (const file of paths) {
      const lister = listers.get(file)!;
      // A file a draft deletes, or no text: it names nothing.
      if (!lister.shown) continue;
      const after = afterDeletion(file, lister.text, deleted);
      lister.text = after.text;
      lister.undone.push(...after.undone);
      lister.of.push(deleted);
      if (after.emptied) {
        gone.add(file);
        deletes.push({ path: file, undone: lister.undone });
        queue.push(deletedFile(file, after.text));
      }
    }
  }

  const rewrites: DeletionPlan["rewrites"] = [];
  const mentions: DeletionPlan["mentions"] = [];
  for (const [file, lister] of [...listers].toSorted(([a], [b]) => a.localeCompare(b))) {
    if (!lister.shown || gone.has(file)) continue;
    const shown = lister.shown.text;
    // Numbered as the file is now: that is the text a line of the dialog opens.
    const said = new Map<number, Mention>();
    for (const deleted of lister.of) {
      for (const mention of afterDeletion(file, lister.text, deleted).mentions) {
        const line = lineBefore(shown, lister.text, mention.line);
        said.set(line, { ...mention, line });
      }
    }
    if (lister.text !== shown) {
      const content = await formatted(projectId, branch, file, lister.text);
      const { base, baseSha } = lister.shown;
      rewrites.push({ path: file, content, base, baseSha, undone: lister.undone });
    }
    const lines = [...said.values()].toSorted((a, b) => a.line - b.line);
    if (lines.length > 0) mentions.push({ path: file, lines });
  }
  if (rewrites.length > MAX_REWRITES) {
    throw new DeletionWaits(
      i18n.t("editor:deletion.tooMany", { count: rewrites.length, most: MAX_REWRITES }),
    );
  }
  return {
    rewrites,
    deletes,
    mentions,
    complete,
    dropsTable: rewrites.some((rewrite) => rewrite.path === SCHEMA_PATH),
  };
}

/**
 * The line of `before` that line `line` of `after` comes from, `after` being `before` with lines
 * taken out (and some changed in place): the lines are walked in order, the same line matched to
 * the next one of `before` that is the same, a changed one to where the walk is.
 */
export function lineBefore(before: string, after: string, line: number) {
  const old = before.split("\n");
  const now = after.split("\n");
  let at = 0;
  for (let index = 0; index < line - 1 && index < now.length; index += 1) {
    const same = old.indexOf(now[index]!, at);
    at = (same === -1 ? at : same) + 1;
  }
  const same = old.indexOf(now[line - 1] ?? "", at);
  return (same === -1 ? at : same) + 1;
}
