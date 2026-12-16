import {
  applyChanges,
  keyChanges,
  readerChange,
  type TextChange,
  type TextSpan,
} from "@repo/element-index";

import { searchRepository } from "#src/api/generated/api";
import { LANGUAGE_IDS } from "#src/components/use-language-server";
import { changesOf, editsByPath, offsetIn, textAt } from "#src/lib/code-locations";
import type { Position, Range } from "#src/lib/completion-items";
import { languageOf } from "#src/lib/files";
import { type LanguageServerClient, ROOT } from "#src/lib/language-server";

// A name renamed in all the code that reads it (gardening test of 2026-12-15, L3 and L12).
// TypeScript looks for a name in the projects it has loaded, those of the files open: opened in
// the file of a table alone, it changed nothing in the applications that read it. And it does not
// link to a column the key of `.values({ … })`, nor to an event the field of its payload. So the
// files that hold the name are opened, TypeScript renames what it links, then each place it
// refuses since is renamed too. Nothing is written before: the server tries the texts.

/** The most files read for one rename: a name as common as `id` is in all of them. */
const MAX_READERS = 200;

/** The questions asked at once: each one has 15 s to be answered. */
const AT_ONCE = 8;

/** The most times what was renamed is read again: a place may hide another one. */
const MAX_ROUNDS = 5;

/**
 * What TypeScript says of a name that is gone, at that name: « Property 'x' does not exist on
 * type » and « Object literal may only specify known properties », with a suggestion or without.
 */
const GONE = new Set([2339, 2551, 2353, 2561]);

/** What TypeScript refuses in a file. */
interface Refused extends TextSpan {
  code: number | undefined;
}

type DiagnosticReport = {
  items?: { range: Range; severity?: number; code?: number | string }[];
};

/** A file TypeScript refuses something in since the rename, at a line from 1. */
export interface LeftPlace {
  path: string;
  line: number;
}

export interface FollowedRename {
  /** The files changed, by path, with their new text. */
  texts: Map<string, string>;
  /** The places renamed. */
  count: number;
  /** What TypeScript refuses since, and nobody could rename: to write by hand. */
  left: LeftPlace[];
}

/**
 * The other files that hold a name, whole: those TypeScript has to read. Not `complete` when the
 * search did not read or say them all.
 */
export async function filesWith(projectId: string, branch: string, path: string, name: string) {
  try {
    const found = await searchRepository(projectId, {
      branch,
      query: name,
      caseSensitive: true,
      wholeWord: true,
      regex: false,
    });
    const paths = found.files
      .map((file) => file.path)
      .filter((other) => other !== path && LANGUAGE_IDS[languageOf(other)] !== undefined);
    return {
      paths: paths.slice(0, MAX_READERS),
      complete:
        paths.length <= MAX_READERS && !found.truncated && !found.partial && !found.timedOut,
    };
  } catch {
    return { paths: [], complete: false };
  }
}

/** `work` on each item, a few at once, the answers in their order. */
async function eachOf<T, R>(items: readonly T[], work: (item: T) => Promise<R>) {
  const done: R[] = [];
  for (let at = 0; at < items.length; at += AT_ONCE) {
    done.push(...(await Promise.all(items.slice(at, at + AT_ONCE).map(work))));
  }
  return done;
}

/**
 * Renames what is at `position` of `path`, and what reads it in the files of `read`: their new
 * texts, none of them written. Undefined when TypeScript does not rename it; the path of a file
 * when TypeScript would change one that is not in `read`, and `readOther` does not give its text.
 */
export async function followRename({
  client,
  path,
  position,
  name,
  next,
  read,
  follow,
  readOther,
}: {
  client: LanguageServerClient;
  path: string;
  position: Position;
  name: string;
  next: string;
  /** The text of the file, and of those that hold the name, by path. */
  read: ReadonlyMap<string, string>;
  /** Whether what TypeScript refuses after it is renamed too: not for a name of its file alone. */
  follow: boolean;
  readOther: (path: string) => Promise<string | undefined>;
}): Promise<FollowedRename | { unread: string } | undefined> {
  const trial = client.files.trial();
  const texts = new Map<string, string>();
  const changed = new Set<string>();
  let count = 0;
  /** What TypeScript refused before the rename, by file, where it is now. */
  const before = new Map<string, Refused[]>();

  const write = (file: string, text: string) => {
    texts.set(file, text);
    trial.write(`${ROOT}${file}`, LANGUAGE_IDS[languageOf(file)] ?? "typescript", text);
  };
  const refusedIn = async (file: string): Promise<Refused[]> => {
    const text = texts.get(file)!;
    const report = await client.request<DiagnosticReport | null>("textDocument/diagnostic", {
      textDocument: { uri: `${ROOT}${file}` },
    });
    return (report?.items ?? []).flatMap(({ range, severity = 1, code }) =>
      severity === 1
        ? [
            {
              from: offsetIn(text, range.start),
              to: offsetIn(text, range.end),
              code: code === undefined ? undefined : Number(code),
            },
          ]
        : [],
    );
  };
  /** What it refuses since the rename only. */
  const refusedSince = async (file: string) => {
    const known = before.get(file) ?? [];
    return (await refusedIn(file)).filter(
      (refused) => !known.some(({ from, code }) => from === refused.from && code === refused.code),
    );
  };
  const change = (file: string, changes: readonly TextChange[]) => {
    const known = (before.get(file) ?? []).map((refused) => {
      const moved = changes
        .filter(({ to }) => to <= refused.from)
        .reduce((by, { from, to, insert }) => by + insert.length - (to - from), 0);
      return { ...refused, from: refused.from + moved };
    });
    before.set(file, known);
    write(file, applyChanges(texts.get(file)!, changes));
    changed.add(file);
    count += changes.length;
  };

  try {
    for (const [file, text] of read) write(file, text);
    const files = [...read.keys()];
    if (follow) {
      const refused = await eachOf(files, refusedIn);
      for (const [index, file] of files.entries()) before.set(file, refused[index]!);
    }
    const edits = editsByPath(
      await client.request<Parameters<typeof editsByPath>[0]>("textDocument/rename", {
        textDocument: { uri: `${ROOT}${path}` },
        position,
        newName: next,
      }),
    );
    if (!edits || edits.size === 0) return undefined;
    for (const [file, inFile] of edits) {
      if (texts.has(file)) continue;
      // A file TypeScript reads in the folder of the branch, which the search did not give.
      const text = await readOther(file);
      if (text === undefined || inFile.some((edit) => textAt(text, edit.range) !== name)) {
        return { unread: file };
      }
      texts.set(file, text);
      files.push(file);
      if (follow) before.set(file, await refusedIn(file));
    }
    for (const [file, inFile] of edits) {
      change(file, changesOf(texts.get(file)!, inFile));
    }
    if (!follow) return { texts: onlyOf(texts, changed), count, left: [] };

    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const refused = await eachOf(files, refusedSince);
      let followed = false;
      for (const [index, file] of files.entries()) {
        const text = texts.get(file)!;
        const changes = new Map<number, TextChange>();
        for (const place of refused[index]!) {
          if (place.code === undefined || !GONE.has(place.code)) continue;
          const made = readerChange(file, text, place, name, next);
          if (made) changes.set(made.from, made);
        }
        if (changes.size === 0) continue;
        change(file, [...changes.values()]);
        followed = true;
      }
      if (!followed) break;
    }

    const left: LeftPlace[] = [];
    for (const file of files) {
      let refused = await refusedSince(file);
      for (let at = 0; at < refused.length;) {
        const place = refused[at]!;
        const text = texts.get(file)!;
        const named = readerChange(file, text, place, name, next);
        const changes = named ? [named] : keyChanges(file, text, place, name, next);
        if (changes.length > 0) {
          // Not said to be that name: kept only if TypeScript then refuses less.
          const was = { known: before.get(file) ?? [], count, changed: changed.has(file) };
          change(file, changes);
          const after = await refusedSince(file);
          if (after.length < refused.length) {
            refused = after;
            continue;
          }
          write(file, text);
          before.set(file, was.known);
          count = was.count;
          if (!was.changed) changed.delete(file);
        }
        at += 1;
      }
      const text = texts.get(file)!;
      for (const { from } of refused) {
        left.push({ path: file, line: text.slice(0, from).split("\n").length });
      }
    }
    return { texts: onlyOf(texts, changed), count, left };
  } finally {
    trial.end();
  }
}

const onlyOf = (texts: ReadonlyMap<string, string>, paths: ReadonlySet<string>) =>
  new Map([...texts].filter(([path]) => paths.has(path)));
