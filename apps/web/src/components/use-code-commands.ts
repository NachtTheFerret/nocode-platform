import { type ColumnRename, columnRenames, readElsewhere } from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  formatRepositoryFile,
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  saveDraft,
} from "#src/api/generated/api";
import type { CodeCommand, FileEditorHandle } from "#src/components/file-editor";
import { filesWith, followRename } from "#src/components/follow-rename";
import { settledFile, type Shown } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { i18n } from "#src/i18n/i18n";
import {
  type CodeLocation,
  isIdentifier,
  locationsOf,
  offsetIn,
  positionIn,
  textAt,
} from "#src/lib/code-locations";
import type { Position, Range } from "#src/lib/completion-items";
import { listOf } from "#src/lib/format";
import type { LanguageServerClient } from "#src/lib/language-server";

// The commands of the Code view (F-code-outils, F-raccourcis): go to a definition, list the
// references of a name, rename it, format the file. TypeScript answers the first three, about the
// branch as it reads it with the text of the file open; the formatter of the project the last.

/** Where to open a file: a line from 1, and a character of it from 0. */
export interface CodeTarget {
  line: number;
  character: number;
}

/** The most places left to write by hand that are named. */
const MAX_PLACES = 3;

/** The references of a name: where it is in the branch, this file first. */
export interface ReferenceList {
  name: string;
  items: CodeLocation[];
}

type PrepareRename = Range | { range: Range; placeholder: string } | { defaultBehavior: boolean };

/** Whether a range holds a position, its ends included: the caret at the end of a name is on it. */
const holds = (range: Range, { line, character }: Position) =>
  (range.start.line < line || (range.start.line === line && range.start.character <= character)) &&
  (range.end.line > line || (range.end.line === line && range.end.character >= character));

const byPlace = (path: string) => (a: CodeLocation, b: CodeLocation) =>
  Number(b.path === path) - Number(a.path === path) ||
  a.path.localeCompare(b.path) ||
  a.range.start.line - b.range.start.line ||
  a.range.start.character - b.range.start.character;

export function useCodeCommands({
  projectId,
  branch,
  path,
  editor,
  client,
  server,
  readOnly,
  formats,
  onColumns,
  onOpen,
}: {
  projectId: string;
  branch: string;
  path: string;
  editor: RefObject<FileEditorHandle | null>;
  /** TypeScript itself, which a rename gives the texts of several files. */
  client: LanguageServerClient | undefined;
  /**
   * Whether TypeScript answers about this file: it does not read every file (`none`), and starts
   * before it answers. The commands that ask it say so otherwise.
   */
  server: "ready" | "starting" | "none";
  /** Why nothing is written in the file now: read only, or a merge on its way. */
  readOnly: string | undefined;
  /** Whether the formatter of the project formats this file. */
  formats: boolean;
  /** The columns renamed in this file, before its text is written: its draft keeps them (L4). */
  onColumns: (renames: ColumnRename[]) => void;
  /** Opens another file of the branch, at a place of it. */
  onOpen: (path: string, at: CodeTarget) => void;
}) {
  const { t } = useTranslation("editor");
  const queryClient = useQueryClient();
  /** What the last command says: why it did nothing, or what it did. */
  const [notice, setNotice] = useState<string>();
  const [references, setReferences] = useState<ReferenceList>();
  const [busy, setBusy] = useState(false);

  /** Opens a place of the branch: in this file, the caret goes there. */
  const open = (location: CodeLocation) => {
    const at = { line: location.range.start.line + 1, character: location.range.start.character };
    if (location.path === path) editor.current?.goTo(at.line, at.character);
    else onOpen(location.path, at);
  };

  /** A question of TypeScript about the name at the caret, or why there is no answer. */
  const askAtCaret = async <T>(method: string, params: object = {}) => {
    const handle = editor.current;
    if (!handle) return undefined;
    if (server !== "ready") {
      setNotice(server === "none" ? t("code.notRead") : t("code.notReady"));
      return undefined;
    }
    const position = handle.caret();
    return { handle, position, answer: await handle.ask<T>(method, { position, ...params }) };
  };

  const definition = async () => {
    const asked = await askAtCaret<Parameters<typeof locationsOf>[0]>("textDocument/definition");
    if (!asked) return;
    const { inside, outside } = locationsOf(asked.answer);
    const first = inside[0];
    if (first) open(first);
    else if (outside[0] !== undefined) {
      setNotice(t("code.definitionOutside", { path: outside[0] }));
    } else setNotice(t("code.noDefinition"));
  };

  const findReferences = async () => {
    const asked = await askAtCaret<Parameters<typeof locationsOf>[0]>("textDocument/references", {
      context: { includeDeclaration: true },
    });
    if (!asked) return;
    const { inside } = locationsOf(asked.answer);
    const here = inside.find(
      (location) => location.path === path && holds(location.range, asked.position),
    );
    if (inside.length === 0 || !here) {
      setNotice(t("code.noReference"));
      return;
    }
    setReferences({
      name: textAt(asked.handle.text(), here.range),
      items: inside.toSorted(byPlace(path)),
    });
  };

  /**
   * Renames a name and the code that reads it, in this file and in the others, saved as their
   * drafts: why it did not, or nothing, its count said. Each file is read as it is now, its draft
   * if it has one, and TypeScript is given those texts: nothing is written before it said all that
   * changes. A name others may read is looked for in the whole branch, and what TypeScript refuses
   * after the rename is renamed too (follow-rename.ts).
   */
  const renameTo = async (
    handle: FileEditorHandle,
    position: Position,
    name: string,
    next: string,
  ): Promise<string | undefined> => {
    if (!isIdentifier(next)) {
      return t("code.notAName", { name: next });
    }
    if (!client) return t("code.notReady");
    setBusy(true);
    /** The other files already saved renamed, as their drafts. */
    const renamed: string[] = [];
    try {
      const text = handle.text();
      const follow = readElsewhere(path, text, offsetIn(text, position));
      const found = follow
        ? await filesWith(projectId, branch, path, name)
        : { paths: [], complete: true };
      const others = new Map<string, Shown>();
      const readOther = async (other: string) => {
        const settled = await settledFile(projectId, branch, other);
        // Its pane holds what is not saved: renamed without it, it would be written over.
        if ("failure" in settled) return undefined;
        if (settled.shown) others.set(other, settled.shown);
        return settled.shown?.text;
      };
      const texts = await Promise.all(found.paths.map(readOther));
      const made = await followRename({
        client,
        path,
        position,
        name,
        next,
        read: new Map([
          [path, text],
          ...[...others].map(([other, shown]) => [other, shown.text] as const),
        ]),
        follow,
        readOther,
      });
      if (!made) return t("code.renameFailed", { name });
      if ("unread" in made) {
        return others.has(made.unread)
          ? t("code.otherChanged", { path: made.unread, name })
          : t("code.otherUnread", { path: made.unread, name });
      }
      // Typed while TypeScript answered: the places it gave are no longer those.
      if (handle.text() !== text) return t("code.typedMeanwhile", { name });
      for (const [other, content] of made.texts) {
        if (other === path) continue;
        const { text: was, base, baseSha, previous } = others.get(other)!;
        const saved = await saveDraft(projectId, {
          branch,
          path: other,
          content,
          base,
          baseSha,
          previous,
          renames: columnRenames(other, was, content),
        });
        renamed.push(other);
        queryClient.setQueryData(getReadDraftQueryKey(projectId, { branch, path: other }), saved);
      }
      const here = made.texts.get(path);
      if (here !== undefined) {
        onColumns(columnRenames(path, text, here));
        handle.rewrite(here);
      }
      const said =
        renamed.length > 0
          ? i18n.t("editor:code.renamedAcross", {
              name,
              next,
              count: made.count,
              files: i18n.t("editor:files.count", { count: made.texts.size }),
            })
          : i18n.t("editor:code.renamed", { name, next, count: made.count });
      setNotice(
        [
          said,
          ...(made.left.length > 0
            ? [
                i18n.t("editor:code.renameLeft", {
                  name,
                  count: made.left.length,
                  places: listOf(
                    made.left.slice(0, MAX_PLACES).map(({ path: at, line }) => `${at}:${line}`),
                  ),
                }),
              ]
            : []),
          ...(found.complete && !texts.includes(undefined)
            ? []
            : [i18n.t("editor:code.renameNotAll", { name })]),
        ].join(" "),
      );
      return undefined;
    } catch (error) {
      return renamed.length === 0
        ? t("code.renamedNowhere", { name: name, reason: repositoryRefusal(error) })
        : t("code.renameStopped", {
            reason: repositoryRefusal(error),
            name,
            files: listOf(renamed),
          });
    } finally {
      if (renamed.length > 0) {
        void queryClient.invalidateQueries({
          queryKey: getListDraftsQueryKey(projectId, { branch }),
        });
      }
      setBusy(false);
    }
  };

  const rename = async () => {
    if (readOnly !== undefined) {
      setNotice(t("code.renameReadOnly", { reason: readOnly }));
      return;
    }
    const asked = await askAtCaret<PrepareRename | null>("textDocument/prepareRename");
    if (!asked) return;
    const { handle, position, answer } = asked;
    const range =
      answer && "start" in answer ? answer : answer && "range" in answer ? answer.range : undefined;
    if (!range) {
      setNotice(t("code.nothingToRename"));
      return;
    }
    const name = textAt(handle.text(), range);
    const found = await handle.ask<Parameters<typeof locationsOf>[0]>("textDocument/references", {
      position,
      context: { includeDeclaration: true },
    });
    const { inside } = locationsOf(found);
    const here = inside.filter((location) => location.path === path).length;
    const files = new Set(
      inside.flatMap((location) => (location.path === path ? [] : [location.path])),
    );
    const elsewhere = inside.length - here;
    handle.rename({
      start: range.start,
      end: range.end,
      name,
      note:
        elsewhere > 0
          ? i18n.t("editor:code.placesAcross", {
              here: i18n.t("editor:code.places", { count: Math.max(here, 1) }),
              count: elsewhere,
              files: i18n.t("editor:files.count", { count: files.size }),
            })
          : i18n.t("editor:code.places", { count: Math.max(here, 1) }),
      onRename: (next) =>
        void renameTo(handle, position, name, next).then((refused) => {
          if (refused !== undefined) setNotice(refused);
        }),
    });
  };

  /**
   * Renames the name at an offset of the file, and the code that reads it, from a view that is not
   * the code (the form of a table): why it did not, which that view says, or nothing. `name` is the
   * name that view read there: a text changed since is not renamed by a guess.
   */
  const renameAt = async (offset: number, name: string, next: string) => {
    if (readOnly !== undefined) return t("code.renameReadOnly", { reason: readOnly });
    const handle = editor.current;
    if (!handle) return t("code.codeReading");
    if (server !== "ready") {
      return server === "none" ? t("code.notRenamedHere") : t("code.notReady");
    }
    setNotice(undefined);
    const text = handle.text();
    const position = positionIn(text, offset);
    const answer = await handle.ask<PrepareRename | null>("textDocument/prepareRename", {
      position,
    });
    const range =
      answer && "start" in answer ? answer : answer && "range" in answer ? answer.range : undefined;
    if (!range || textAt(text, range) !== name) {
      return t("code.renameInCode", { name });
    }
    return renameTo(handle, position, name, next);
  };

  const format = async () => {
    const handle = editor.current;
    if (!handle) return;
    if (readOnly !== undefined) {
      setNotice(t("code.formatReadOnly", { reason: readOnly }));
      return;
    }
    if (!formats) {
      setNotice(t("code.onlyTypeScript"));
      return;
    }
    setBusy(true);
    try {
      const content = handle.text();
      const formatted = await formatRepositoryFile(projectId, { branch, path, content });
      if (formatted.content === content) setNotice(t("code.alreadyFormatted"));
      else {
        handle.replace(formatted.content);
        setNotice(undefined);
      }
    } catch (error) {
      setNotice(repositoryRefusal(error));
    } finally {
      setBusy(false);
    }
  };

  const run = (command: CodeCommand) => {
    setNotice(undefined);
    switch (command) {
      case "definition":
        return void definition();
      case "references":
        return void findReferences();
      case "rename":
        return void rename();
      case "format":
        return void format();
    }
  };

  return {
    run,
    busy,
    notice,
    clearNotice: () => setNotice(undefined),
    say: (said: string) => setNotice(said),
    renameAt,
    references,
    closeReferences: () => setReferences(undefined),
    open,
  };
}
