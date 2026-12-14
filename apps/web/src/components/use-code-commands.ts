import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useState } from "react";

import {
  formatRepositoryFile,
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  readDraft,
  readRepositoryFile,
  saveDraft,
} from "#src/api/generated/api";
import type { CodeCommand, FileEditorHandle } from "#src/components/file-editor";
import { repositoryRefusal } from "#src/components/repository-settings";
import {
  type CodeLocation,
  editsByPath,
  isIdentifier,
  locationsOf,
  positionIn,
  type TextEdit,
  textAt,
  withEdits,
} from "#src/lib/code-locations";
import type { Position, Range } from "#src/lib/completion-items";
import { countOf } from "#src/lib/format";

// The commands of the Code view (F-code-outils, F-raccourcis): go to a definition, list the
// references of a name, rename it, format the file. TypeScript answers the first three, about the
// branch as it reads it with the text of the file open; the formatter of the project the last.

/** Where to open a file: a line from 1, and a character of it from 0. */
export interface CodeTarget {
  line: number;
  character: number;
}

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
  server,
  readOnly,
  formats,
  onOpen,
}: {
  projectId: string;
  branch: string;
  path: string;
  editor: RefObject<FileEditorHandle | null>;
  /**
   * Whether TypeScript answers about this file: it does not read every file (`none`), and starts
   * before it answers. The commands that ask it say so otherwise.
   */
  server: "ready" | "starting" | "none";
  /** Why nothing is written in the file now: read only, or a merge on its way. */
  readOnly: string | undefined;
  /** Whether the formatter of the project formats this file. */
  formats: boolean;
  /** Opens another file of the branch, at a place of it. */
  onOpen: (path: string, at: CodeTarget) => void;
}) {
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
      setNotice(
        server === "none"
          ? "TypeScript ne lit pas ce fichier : ses noms n'ont ni définition ni références."
          : "TypeScript n'est pas prêt : réessayez dans un instant.",
      );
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
      setNotice(`Sa définition est hors du dépôt : ${outside[0]}.`);
    } else setNotice("Aucune définition ici : placez le curseur sur un nom.");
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
      setNotice("Aucune référence ici : placez le curseur sur un nom.");
      return;
    }
    setReferences({
      name: textAt(asked.handle.text(), here.range),
      items: inside.toSorted(byPlace(path)),
    });
  };

  /**
   * The new name written where TypeScript says, in this file and in the others. Another file is
   * read as it is now, its draft if it has one: TypeScript read it as the branch has it, so each
   * place must still hold the name, or nothing is written.
   */
  /**
   * Another file as a rename writes it: its draft, or else the file of the branch. Its draft is
   * asked, not looked for in the list, which may not know it yet: a rename written over the file
   * would lose the draft.
   */
  const readOther = async (other: string) => {
    try {
      const draft = await readDraft(projectId, { branch, path: other });
      return { content: draft.content, base: draft.base, baseSha: draft.baseSha };
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error;
    }
    const file = await readRepositoryFile(projectId, { branch, path: other });
    return {
      content: file.encoding === "utf-8" ? (file.content ?? null) : null,
      base: file.commit,
      baseSha: file.sha as string | null,
    };
  };

  /** Renames a name and the code that reads it: why it did not, or nothing, its count said. */
  const renameTo = async (
    handle: FileEditorHandle,
    position: Position,
    name: string,
    next: string,
  ): Promise<string | undefined> => {
    if (!isIdentifier(next)) {
      return `« ${next} » n'est pas un nom : des lettres, des chiffres, _ ou $.`;
    }
    setBusy(true);
    /** The other files already saved renamed, as their drafts. */
    const renamed: string[] = [];
    try {
      const answer = await handle.ask<Parameters<typeof editsByPath>[0]>("textDocument/rename", {
        position,
        newName: next,
      });
      const byPath = editsByPath(answer);
      if (!byPath || byPath.size === 0) return `TypeScript n'a pas pu renommer ${name}.`;
      const others: { path: string; content: string; base: string; baseSha: string | null }[] = [];
      for (const [other, edits] of byPath) {
        if (other === path) continue;
        const read = await readOther(other);
        if (read.content === null) {
          return `${other} ne se lit pas : ${name} n'est renommé nulle part.`;
        }
        const content = read.content;
        if (edits.some((edit) => textAt(content, edit.range) !== name)) {
          return `${other} a changé depuis que TypeScript l'a lu (son brouillon) : ${name} n'est renommé nulle part. Renommez-le à la main.`;
        }
        others.push({
          path: other,
          content: withEdits(content, edits),
          base: read.base,
          baseSha: read.baseSha,
        });
      }
      for (const other of others) {
        const saved = await saveDraft(projectId, { branch, ...other });
        renamed.push(other.path);
        queryClient.setQueryData(
          getReadDraftQueryKey(projectId, { branch, path: other.path }),
          saved,
        );
      }
      const here: readonly TextEdit[] = byPath.get(path) ?? [];
      if (here.length > 0) handle.edit(here);
      const count = [...byPath.values()].reduce((total, edits) => total + edits.length, 0);
      setNotice(
        `${name} devient ${next} : ${countOf(count, "occurrence")}${
          others.length > 0 ? ` dans ${countOf(byPath.size, "fichier")}` : ""
        }.`,
      );
      return undefined;
    } catch (error) {
      return renamed.length === 0
        ? `${name} n'est renommé nulle part : ${repositoryRefusal(error)}`
        : `Le renommage s'est arrêté : ${repositoryRefusal(error)} ${name} est déjà renommé dans ${renamed.join(", ")} (leur brouillon), pas ailleurs.`;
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
      setNotice(`Rien ne se renomme : ${readOnly}.`);
      return;
    }
    const asked = await askAtCaret<PrepareRename | null>("textDocument/prepareRename");
    if (!asked) return;
    const { handle, position, answer } = asked;
    const range =
      answer && "start" in answer ? answer : answer && "range" in answer ? answer.range : undefined;
    if (!range) {
      setNotice("Rien à renommer ici : placez le curseur sur un nom.");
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
        `${countOf(Math.max(here, 1), "occurrence")} dans ce fichier` +
        (elsewhere > 0
          ? `, ${countOf(elsewhere, "autre")} dans ${countOf(files.size, "fichier")}`
          : ""),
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
    if (readOnly !== undefined) return `Rien ne se renomme : ${readOnly}.`;
    const handle = editor.current;
    if (!handle) return "Le code du fichier n'est pas encore lu : réessayez dans un instant.";
    if (server !== "ready") {
      return server === "none"
        ? "TypeScript ne lit pas ce fichier : rien ne s'y renomme."
        : "TypeScript n'est pas prêt : réessayez dans un instant.";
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
      return `TypeScript ne renomme pas ${name} ici : relisez le fichier dans la vue Code.`;
    }
    return renameTo(handle, position, name, next);
  };

  const format = async () => {
    const handle = editor.current;
    if (!handle) return;
    if (readOnly !== undefined) {
      setNotice(`Rien ne se formate : ${readOnly}.`);
      return;
    }
    if (!formats) {
      setNotice("Seuls les fichiers TypeScript (.ts) se formatent ici.");
      return;
    }
    setBusy(true);
    try {
      const content = handle.text();
      const formatted = await formatRepositoryFile(projectId, { branch, path, content });
      if (formatted.content === content) setNotice("Le fichier était déjà formaté.");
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
