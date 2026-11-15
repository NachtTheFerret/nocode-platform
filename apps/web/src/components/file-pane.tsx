import { useQueryClient } from "@tanstack/react-query";
import { FileCode, GitMerge, RefreshCw, Search, Undo2 } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useId, useRef, useState } from "react";

import {
  discardDraft,
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  mergeDraft,
  saveDraft,
  useReadDraft,
  useReadRepositoryFile,
} from "#src/api/generated/api";
import type { DraftsDraftsItem, Project } from "#src/api/generated/api.schemas";
import type { Cursor, FileEditorHandle } from "#src/components/file-editor";
import { LoadError, Loading } from "#src/components/load-state";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import {
  LANGUAGE_IDS,
  STATUS_TEXT,
  type useLanguageServer,
} from "#src/components/use-language-server";
import {
  fileName,
  folderOf,
  LANGUAGE_NAMES,
  languageOf,
  lineEndings,
  readOnlyReason,
} from "#src/lib/files";
import { countOf, plural, sizeOf } from "#src/lib/format";

// The editor comes with the first file opened, in a chunk of its own.
const FileEditor = lazy(() => import("#src/components/file-editor"));

/** How long typing pauses before the draft is saved. */
export const SAVE_DELAY_MS = 600;

type SaveState = { state: "idle" | "saving" | "saved" } | { state: "failed"; why: string };

const notOn404 = (count: number, error: Error & { status?: number }) =>
  error.status !== undefined && error.status < 500 ? false : count < 3;

/**
 * A file of the branch in the editor, and its draft: what is typed is saved as a draft a moment
 * later, and on leaving the file; a draft the branch went past is merged on demand.
 */
export function FilePane({
  project,
  branch,
  path,
  summary,
  readOnlyBranch,
  languageServer,
}: {
  project: Project;
  branch: string;
  path: string;
  /** Its draft, as the list of the drafts of the branch gives it; undefined without one. */
  summary: DraftsDraftsItem | undefined;
  /** Why the branch opens read only: protected. */
  readOnlyBranch?: string | undefined;
  /** The language server of the branch, for a file of code. */
  languageServer?: ReturnType<typeof useLanguageServer> | undefined;
}) {
  const queryClient = useQueryClient();
  const titleId = useId();
  const file = useReadRepositoryFile(
    project.id,
    { branch, path },
    { query: { staleTime: 30_000, retry: notOn404 } },
  );
  const draft = useReadDraft(
    project.id,
    { branch, path },
    {
      query: {
        enabled: summary !== undefined,
        staleTime: Number.POSITIVE_INFINITY,
        retry: notOn404,
      },
    },
  );
  const [typed, setTyped] = useState<string>();
  const [save, setSave] = useState<SaveState>({ state: "idle" });
  const [merging, setMerging] = useState(false);
  const [merged, setMerged] = useState<string>();
  /** What is typed waits to be saved. */
  const [queued, setQueued] = useState(false);
  const [cursor, setCursor] = useState<Cursor>({ line: 1, column: 1 });
  const handle = useRef<FileEditorHandle | null>(null);
  const language = languageOf(path);
  const languageId = LANGUAGE_IDS[language];
  const readOnly = readOnlyBranch ?? readOnlyReason(path);

  const fileError = file.error as (Error & { status?: number }) | null;
  const added = summary?.kind === "added";
  const draftData = summary === undefined ? undefined : draft.data;
  // Where the draft starts from: the draft's own base, or the file as read.
  const base =
    draftData !== undefined
      ? { base: draftData.base, baseSha: draftData.baseSha }
      : file.data
        ? { base: file.data.commit, baseSha: file.data.sha }
        : undefined;
  const original = file.data?.encoding === "utf-8" ? (file.data.content ?? "") : undefined;
  const drafted = draftData === undefined ? undefined : draftData.content;
  const shown = typed ?? (drafted !== undefined ? drafted : original);

  const refreshList = () =>
    void queryClient.invalidateQueries({ queryKey: getListDraftsQueryKey(project.id, { branch }) });

  /** Saves the text as a draft, or gives the draft up when the text is the file as read. */
  const persist = async (text: string) => {
    const now = latest.current;
    if (!now.base) return;
    setSave({ state: "saving" });
    try {
      const unchanged =
        now.original !== undefined && text === now.original && now.base.baseSha === now.fileSha;
      if (unchanged) {
        if (now.hasDraft) await discardDraft(project.id, { branch, path });
        queryClient.removeQueries({ queryKey: getReadDraftQueryKey(project.id, { branch, path }) });
      } else {
        const saved = await saveDraft(project.id, {
          branch,
          path,
          content: text,
          base: now.base.base,
          baseSha: now.base.baseSha,
        });
        queryClient.setQueryData(getReadDraftQueryKey(project.id, { branch, path }), saved);
      }
      setSave({ state: "saved" });
      refreshList();
    } catch (error) {
      setSave({ state: "failed", why: repositoryRefusal(error) });
    }
  };

  // What a save reads when it runs: the latest of each, not the one of the render that set it.
  const latest = useRef({
    base,
    original,
    fileSha: file.data?.sha ?? null,
    hasDraft: summary !== undefined,
    persist,
  });
  useEffect(() => {
    latest.current = {
      base,
      original,
      fileSha: file.data?.sha ?? null,
      hasDraft: summary !== undefined,
      persist,
    };
  });

  // Typing waits a moment before it is saved; leaving the file saves what waits.
  const pending = useRef<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (pending.current !== undefined) void latest.current.persist(pending.current);
    },
    [],
  );
  // Closing the tab while a save waits asks first.
  const unsaved = queued || save.state === "saving";
  useEffect(() => {
    if (!unsaved) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [unsaved]);

  const onChange = (text: string) => {
    if (typed === undefined && text === shown) return;
    setTyped(text);
    setMerged(undefined);
    pending.current = text;
    setQueued(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      pending.current = undefined;
      setQueued(false);
      void persist(text);
    }, SAVE_DELAY_MS);
  };

  const giveUp = async () => {
    clearTimeout(timer.current);
    pending.current = undefined;
    setQueued(false);
    setSave({ state: "saving" });
    try {
      await discardDraft(project.id, { branch, path });
      queryClient.removeQueries({ queryKey: getReadDraftQueryKey(project.id, { branch, path }) });
      setTyped(undefined);
      setSave({ state: "idle" });
      refreshList();
    } catch (error) {
      setSave({ state: "failed", why: repositoryRefusal(error) });
    }
  };

  const merge = async () => {
    setMerging(true);
    try {
      const result = await mergeDraft(project.id, { branch, path });
      queryClient.setQueryData(getReadDraftQueryKey(project.id, { branch, path }), result.draft);
      setTyped(undefined);
      setMerged(
        result.deleted
          ? "Le fichier avait été supprimé sur la branche : votre brouillon le recrée."
          : result.conflicts > 0
            ? `${countOf(result.conflicts, "conflit")} à résoudre : gardez une version entre les marques <<<<<<< et >>>>>>>, puis effacez les marques.`
            : "Fusionné sans conflit avec le code de la branche.",
      );
      refreshList();
    } catch (error) {
      setSave({ state: "failed", why: repositoryRefusal(error) });
    } finally {
      setMerging(false);
    }
  };

  // A draft the server has, or one on its way to it: not what a commit already took.
  const hasDraft = summary !== undefined || queued || save.state === "saving";
  const header = (
    <div className="flex items-center gap-2 border-b py-1.5 pr-2 pl-4">
      <FileCode aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h1 id={titleId} className="truncate text-sm font-semibold">
          {fileName(path)}
        </h1>
        <span className="truncate font-mono text-xs text-muted-foreground" title={path}>
          {folderOf(path) || "racine du dépôt"}
        </span>
      </div>
      <p role="status" className="shrink-0 text-xs text-muted-foreground">
        {save.state === "saving"
          ? "Enregistrement…"
          : hasDraft
            ? save.state === "saved"
              ? "Brouillon enregistré"
              : "Brouillon"
            : ""}
      </p>
      {hasDraft && !readOnly && (
        <Button variant="ghost" size="sm" onClick={() => void giveUp()}>
          <Undo2 aria-hidden /> Abandonner le brouillon
        </Button>
      )}
      {shown !== undefined && shown !== null && (
        <IconButton
          label="Chercher dans le fichier"
          title="Chercher (Ctrl F dans le fichier)"
          onClick={() => handle.current?.search()}
        >
          <Search aria-hidden />
        </IconButton>
      )}
    </div>
  );

  const waiting = file.isPending || (summary !== undefined && draft.isPending);
  if (waiting) {
    return (
      <>
        {header}
        <div className="p-6">
          <Loading>Lecture du fichier…</Loading>
        </div>
      </>
    );
  }
  if (!file.data && !(added && draftData)) {
    return (
      <>
        {header}
        <div className="p-6">
          {fileError?.status === 404 ? (
            <p>Ce fichier n'existe pas sur la branche {branch}, ou plus.</p>
          ) : fileError?.status === 413 ? (
            <p>Ce fichier est trop gros pour l'éditeur : plus de 2 Mo.</p>
          ) : (
            <LoadError onRetry={() => void file.refetch()}>
              {repositoryRefusal(fileError)}
            </LoadError>
          )}
        </div>
      </>
    );
  }
  if (file.data?.encoding === "binary") {
    return (
      <>
        {header}
        <p className="p-6">
          Fichier binaire ({sizeOf(file.data.size)}) : il ne s'ouvre pas dans l'éditeur.
        </p>
      </>
    );
  }
  if (shown === null) {
    return (
      <>
        {header}
        <div className="flex flex-col items-start gap-3 p-6">
          <p>Ce fichier sera supprimé au prochain commit.</p>
          <Button variant="outline" size="sm" onClick={() => void giveUp()}>
            <Undo2 aria-hidden /> Garder le fichier
          </Button>
        </div>
      </>
    );
  }

  const text = shown ?? "";
  const lines = text.split("\n").length;
  const notices: { key: string; tone: "info" | "warn"; content: ReactNode }[] = [];
  if (readOnly !== undefined) {
    notices.push({ key: "readonly", tone: "info", content: `Lecture seule : ${readOnly}.` });
  }
  if (save.state === "failed") {
    notices.push({ key: "save", tone: "warn", content: `Brouillon non enregistré : ${save.why}` });
  }
  if (summary?.stale && typed === undefined && readOnlyBranch === undefined) {
    notices.push({
      key: "stale",
      tone: "warn",
      content: (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          Le code a changé sur la branche depuis votre brouillon : fusionnez-le avant de le
          commiter.
          <Button size="sm" variant="outline" disabled={merging} onClick={() => void merge()}>
            <GitMerge aria-hidden /> {merging ? "Fusion…" : "Fusionner"}
          </Button>
        </span>
      ),
    });
  } else if (summary?.conflicted && typed === undefined && merged === undefined) {
    notices.push({
      key: "conflicts",
      tone: "warn",
      content:
        "Conflits à résoudre : gardez une version entre les marques <<<<<<< et >>>>>>>, puis effacez les marques.",
    });
  }
  if (merged !== undefined) notices.push({ key: "merged", tone: "info", content: merged });

  return (
    <>
      {header}
      {notices.map((notice) => (
        <div
          key={notice.key}
          className={
            notice.tone === "warn"
              ? "border-b border-status-waiting/40 bg-status-waiting/10 px-4 py-1.5 text-sm"
              : "border-b bg-muted/50 px-4 py-1.5 text-sm"
          }
        >
          {notice.content}
        </div>
      ))}
      <div className="min-h-0 flex-1 [--code-leading:1.5] [--code-size:0.8125rem]">
        <Suspense fallback={<Loading>Chargement de l'éditeur…</Loading>}>
          <FileEditor
            fileKey={`${branch}\u0000${path}`}
            text={text}
            language={language}
            readOnly={readOnly !== undefined}
            labelledBy={titleId}
            languageServer={
              languageId && languageServer?.client
                ? { client: languageServer.client, path, languageId }
                : undefined
            }
            onChange={onChange}
            onCursor={setCursor}
            onReady={(ready) => {
              handle.current = ready;
            }}
          />
        </Suspense>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-1 font-mono text-xs text-muted-foreground">
        <span>{LANGUAGE_NAMES[language]}</span>
        {languageId && languageServer && (
          <span role="status" className="flex items-center gap-1 font-sans">
            <span>{STATUS_TEXT[languageServer.status].text}</span>
            {STATUS_TEXT[languageServer.status].reconnect && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-xs"
                onClick={languageServer.reconnect}
              >
                Reconnecter
              </Button>
            )}
          </span>
        )}
        <span>UTF-8 · {lineEndings(text)}</span>
        <span>
          Ln {cursor.line}, Col {cursor.column}
        </span>
        <span>
          {lines} {plural(lines, "ligne")}
        </span>
        {file.data && (
          <span className="ml-auto" title={file.data.commit}>
            lu à {file.data.commit.slice(0, 7)}
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-xs"
          onClick={() => void file.refetch()}
        >
          <RefreshCw aria-hidden /> Relire
        </Button>
      </div>
    </>
  );
}
