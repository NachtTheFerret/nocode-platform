import { Tabs } from "@base-ui/react/tabs";
import { useQueryClient } from "@tanstack/react-query";
import { FilePlus, GitCommitHorizontal, ListFilter, Plus } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import {
  deleteRepositoryFile,
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  moveDraft,
  saveDrafts,
  useListDrafts,
} from "#src/api/generated/api";
import type { Project, Repository } from "#src/api/generated/api.schemas";
import { BranchMenu } from "#src/components/branch-menu";
import { ChangesDialog } from "#src/components/changes-dialog";
import {
  ChecksStatus,
  DevStatus,
  LockfileStatus,
  MigrationsStatus,
} from "#src/components/checks-status";
import { DeleteFileDialog } from "#src/components/delete-file-dialog";
import { type DeletionPlan, deletionPlan } from "#src/components/deletion-plan";
import { EditorHome } from "#src/components/editor-home";
import { type DraftMark, FileExplorer, type MoveOutcome } from "#src/components/file-explorer";
import { FilePane } from "#src/components/file-pane";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { QueryState } from "#src/components/load-state";
import { importRewrites, importersOf, ownRewrite } from "#src/components/move-imports";
import { NewEventDialog } from "#src/components/new-event-dialog";
import { NewFunctionDialog } from "#src/components/new-function-dialog";
import { NewModuleDialog } from "#src/components/new-module-dialog";
import { NewTableDialog } from "#src/components/new-table-dialog";
import { NewWorkflowDialog } from "#src/components/new-workflow-dialog";
import { repositoryRefusal } from "#src/components/repository-settings";
import { SearchPanel, type SearchRequest } from "#src/components/search-panel";
import { TestMode } from "#src/components/test-mode/test-mode";
import { Button } from "#src/components/ui/button";
import { DrawerEdge, useDrawerWidth } from "#src/components/ui/drawer-edge";
import { IconButton } from "#src/components/ui/icon-button";
import { TabList } from "#src/components/ui/page-tabs";
import type { CodeTarget } from "#src/components/use-code-commands";
import {
  LANGUAGE_IDS,
  useDraftsInServer,
  useLanguageServer,
} from "#src/components/use-language-server";
import { anyDraftUnsaved, draftQueue, subscribeDraftsUnsaved } from "#src/lib/draft-queue";
import { folderOf, foldersAbove, languageOf } from "#src/lib/files";
import { useHoldUnload } from "#src/lib/hold-unload";
import { KEYMAP, useShortcut } from "#src/lib/keymap";
import { rememberFile, setPreferences, usePreference } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

/** What the lower part of the explorer shows: the tree of the files, or the search in them. */
/**
 * The pane of the file open, which tells once it is gone: its unmount queues the save of what it
 * typed and still waits, which whoever waits for it can then drop.
 */
function PaneLife({
  waiting,
  children,
}: {
  /** Whoever waits for it to be gone. */
  waiting: RefObject<(() => void)[]>;
  children: ReactNode;
}) {
  useEffect(
    () => () => {
      for (const resolve of waiting.current.splice(0)) resolve();
    },
    [waiting],
  );
  return children;
}

/** The narrowest the explorer gets: its own width at the least, 14 rem. */
const EXPLORER_MIN = 224;

type Side = "files" | "search";
const SIDES = ["files", "search"] as const satisfies Side[];

/** The text selected in the code, if it is one line a search takes; undefined otherwise. */
function selectedInCode() {
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  const element = node instanceof Element ? node : node?.parentElement;
  if (!selection || !element?.closest(".cm-editor")) return undefined;
  const text = selection.toString();
  return text !== "" && !text.includes("\n") && text.length <= 200 ? text : undefined;
}

/**
 * The editor of a branch: the tree of its files beside the file open, its drafts marked, and the
 * Changements dialog that commits them.
 */
export function EditorWorkspace({
  project,
  repository,
  branch,
  path,
  at,
  test = false,
  migration = false,
  onOpen,
  onClose,
  onArrived,
  onMigration,
  onBranch,
  statusSlot,
}: {
  project: Project;
  repository: Repository;
  branch: string;
  path: string | undefined;
  /** Where the caret goes in the file open. */
  at?: CodeTarget | undefined;
  /** The test mode in place of the file open (ADR 0020). */
  test?: boolean;
  /** The latest migration of the branch, to open under its badge. */
  migration?: boolean;
  onOpen: (path: string, at?: CodeTarget) => void;
  /** Closes the file open: the home of the editor shows. */
  onClose: () => void;
  /** The caret went to `at`. */
  onArrived?: () => void;
  /** The migration asked was opened. */
  onMigration?: () => void;
  onBranch: (branch: string) => void;
  /**
   * Where the header of the page shows the state of the branch, beside that of the project: its
   * checks and its migration (the owner's ask of 2026-12-09, the explorer kept to its files).
   */
  statusSlot?: HTMLElement | null | undefined;
}) {
  const { t } = useTranslation(["editor", "common"]);
  const drafts = useListDrafts(project.id, { branch }, { query: { staleTime: 10_000 } });
  const queryClient = useQueryClient();
  // A file left while its save is on its way, waits or is to be tried again: its pane is gone,
  // but closing the page would still lose it.
  useHoldUnload(useSyncExternalStore(subscribeDraftsUnsaved, anyDraftUnsaved));
  // `apps` open from the start: the applications are what one comes to the editor for.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(["apps", ...(path ? foldersAbove(path) : [])]),
  );
  const [changes, setChanges] = useState(false);
  /** A kept version of a workflow « Retirer » asks to delete (ADR 0022), kept while it closes. */
  const [retiring, setRetiring] = useState<{ path: string; open: boolean }>();
  // The dialog of a new element open, if one is.
  const [creating, setCreating] = useState<
    "workflow" | "function" | "event" | "table" | "module"
  >();
  // The folder of the row last gone to in the tree: where a new element goes, before that of
  // the file open.
  const [place, setPlace] = useState<string>();
  // Opened from the home before any folder of the tree is gone to: the element goes in the code
  // of the first API of the project, not at the root of the repository, which takes none (the
  // dialog said so before anything was typed).
  const [fromHome, setFromHome] = useState(false);
  const firstApi = project.applications.find(
    (application) => application.type === "api" && application.missingSince === null,
  );
  const createFromHome = (kind: "workflow" | "function" | "event" | "table") => {
    setFromHome(true);
    setCreating(kind);
  };
  // Each draft of the open file given up in Changements: the pane shows the file as read again.
  const [discards, setDiscards] = useState(0);
  // The errors TypeScript found in each file opened, by branch and path: the explorer marks them
  // and Changements names them before a commit (J35). A file not opened since is not known.
  const [errorsBy, setErrorsBy] = useState<ReadonlyMap<string, number>>(new Map());
  const errors = new Map(
    [...errorsBy].flatMap(([key, count]) =>
      key.startsWith(`${branch}\u0000`) ? [[key.slice(branch.length + 1), count] as const] : [],
    ),
  );
  const countErrors = (file: string, count: number) =>
    setErrorsBy((current) => {
      const key = `${branch}\u0000${file}`;
      if ((current.get(key) ?? 0) === count) return current;
      const next = new Map(current);
      if (count === 0) next.delete(key);
      else next.set(key, count);
      return next;
    });
  const [side, setSide] = useState<Side>("files");
  // « Éléments seulement » (ADR 0019): the tree keeps the files the index knows, drafts included.
  // Until the index is read, it shows them all.
  const elementsOnly = usePreference((preferences) => preferences.elementsOnly);
  const elementIndex = useIndexWithDrafts(project.id, branch, { enabled: elementsOnly });
  // The test mode starts on the workflow of the file open, an event from its schema (J40).
  const testIndex = useIndexWithDrafts(project.id, branch, { enabled: test });
  const testElements = testIndex.data?.elements ?? [];
  const openedWorkflow = testElements.find(
    (element) => element.kind === "workflow" && element.path === path,
  );
  const testSource = {
    file: path,
    opened: openedWorkflow?.kind === "workflow" ? openedWorkflow.slug : undefined,
    eventFields: new Map(
      testElements.flatMap((element) =>
        element.kind === "event" && element.name !== undefined && element.schema !== undefined
          ? [[element.name, element.schema.fields] as const]
          : [],
      ),
    ),
  };
  const elementPaths = useMemo(
    () =>
      elementsOnly && elementIndex.data
        ? new Set(elementIndex.data.elements.map((element) => element.path))
        : undefined,
    [elementsOnly, elementIndex.data],
  );
  // The width given to the explorer, kept in this browser as the drawers' are (F-deplacer).
  const explorerWidth = useDrawerWidth("explorer");
  const [searchRequest, setSearchRequest] = useState<SearchRequest>();
  const [newFile, setNewFile] = useState<{ folder: string }>();
  // Ctrl Maj E: the tree takes the focus once it shows.
  const [treeRequest, setTreeRequest] = useState(0);
  const filesPanel = useRef<HTMLDivElement>(null);
  useShortcut(KEYMAP.searchFiles, () => {
    const text = selectedInCode();
    setSide("search");
    setSearchRequest((current) => ({ id: (current?.id ?? 0) + 1, text }));
  });
  useShortcut(KEYMAP.explorer, () => {
    setSide("files");
    setTreeRequest((count) => count + 1);
  });
  useEffect(() => {
    if (treeRequest === 0) return;
    filesPanel.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus();
  }, [treeRequest]);
  // From the first file of code opened: one TypeScript for the files of the branch.
  const languageServer = useLanguageServer(
    project.id,
    branch,
    path !== undefined && LANGUAGE_IDS[languageOf(path)] !== undefined,
  );
  useDraftsInServer(languageServer.client, project.id, branch, drafts.data, {
    shown: path,
    errors,
    onErrors: countErrors,
  });

  // The folders of a file opened, open in the tree: once per file, so that one can close them.
  const [openedFor, setOpenedFor] = useState(path);
  if (path !== openedFor) {
    setOpenedFor(path);
    // A file opened from elsewhere (a search, a link): its folder is the place again.
    setPlace(undefined);
    if (path) {
      const missing = foldersAbove(path).filter((folder) => !expanded.has(folder));
      if (missing.length > 0) setExpanded(new Set([...expanded, ...missing]));
    }
  }

  // The home lists the files opened last in the project.
  useEffect(() => {
    if (path) rememberFile(project.id, path);
  }, [project.id, path]);

  const list = drafts.data?.drafts ?? [];
  const marks = new Map<string, DraftMark>(
    list.map((draft) => [
      draft.path,
      { kind: draft.kind, attention: draft.stale || draft.conflicted },
    ]),
  );
  // The drafts as they stand, and the head under them: the search is done again when they change.
  const stamp = drafts.data
    ? [drafts.data.head, ...list.map((draft) => `${draft.path}@${draft.updatedAt}`)].join("|")
    : "";
  const workspace = repository.workspace!;
  // A protected environment's branch: read only, as git hosts make it.
  const protectedBy = project.environments.find(
    (environment) => environment.protected && environment.branch === branch,
  );
  // A file opens once the drafts are read, as what is typed before would be saved over its draft:
  // until then, the pane says why it waits, and the explorer need not.
  const draftsFailed = drafts.isError
    ? t("drafts.unread", { reason: repositoryRefusal(drafts.error) })
    : undefined;
  const paneSaysIt = Boolean(path) && !test && drafts.data === undefined;
  const creationRefused = drafts.data === undefined || protectedBy !== undefined;
  // Dev, when it runs this branch: each commit deploys it.
  const devHere = project.environments.find(
    (environment) => environment.deployedByTool && (environment.branch ?? "dev") === branch,
  );

  // An empty file, as a draft that creates it from the head the drafts were read at: the API
  // refuses it if the branch, or a draft, has it since.
  const addEmptyFile = async (file: string) => {
    if (!drafts.data) throw new Error("The drafts of the branch are not read");
    const saved = await saveDrafts(project.id, {
      branch,
      drafts: [{ path: file, content: "", base: drafts.data.head, baseSha: null }],
    });
    for (const draft of saved.drafts) {
      queryClient.setQueryData(
        getReadDraftQueryKey(project.id, { branch, path: draft.path }),
        draft,
      );
    }
    await queryClient.invalidateQueries({
      queryKey: getListDraftsQueryKey(project.id, { branch }),
    });
  };
  // A new file opens, as a new workflow does.
  const createFile = async (file: string) => {
    await addEmptyFile(file);
    onOpen(file);
  };
  // A new folder (F-deplacer): git keeps no empty folder, so an empty `.gitkeep` holds it, a draft
  // as a new file is; the folder opens in the tree, where the drafts make it.
  const createFolder = async (folder: string) => {
    const keep = `${folder}/.gitkeep`;
    await addEmptyFile(keep);
    setExpanded((current) => new Set([...current, ...foldersAbove(keep)]));
  };
  // Whoever waits for the pane of the file open to be gone.
  const paneGone = useRef<(() => void)[]>([]);
  const paneShown = !test && path !== undefined && drafts.data !== undefined;

  // A file deleted from the explorer: a draft that deletes it from the branch as it is now, or,
  // a file that only a draft adds, that draft given up; with it, the files that listed it, as the
  // plan of its deletion wrote them without it (the owner's ask of 2026-12-09), all or none. Open,
  // the file closes first, and waits for its pane to be gone: what it typed and still waits is
  // queued then, and goes with the file, rather than writing it again after the deletion. A file
  // open among those that listed it closes too, and opens again with its new text: closed, it
  // saves what was typed in it last, so the files that listed it are read again. A file open that
  // the deletion empties, deleted with it, closes and stays closed.
  const deleteFile = async (file: string, shown: DeletionPlan) => {
    const closePane = async () => {
      const gone = new Promise<void>((resolve) => paneGone.current.push(resolve));
      onClose();
      await gone;
    };
    const rewritten = shown.rewrites.map((rewrite) => rewrite.path);
    const listerShown =
      paneShown && path !== undefined && rewritten.includes(path) ? path : undefined;
    const emptiedShown =
      paneShown && path !== undefined && shown.deletes.some((deleted) => deleted.path === path);
    if ((file === path && paneShown) || listerShown !== undefined || emptiedShown) {
      await closePane();
    }
    try {
      const plan = listerShown === undefined ? shown : await deletionPlan(project.id, branch, file);
      await draftQueue(project.id, branch, file).giveUp(async () => {
        const deleted = await deleteRepositoryFile(project.id, {
          branch,
          path: file,
          rewrites: plan.rewrites.map(({ path: listed, content, base, baseSha }) => ({
            path: listed,
            content,
            base,
            baseSha,
          })),
          ...(plan.deletes.length > 0 && { deletes: plan.deletes.map((other) => other.path) }),
        });
        for (const [at, draft] of [
          [file, deleted.file],
          ...deleted.rewritten.map((rewrite) => [rewrite.path, rewrite.draft] as const),
          ...deleted.deleted.map((other) => [other.path, other.draft] as const),
        ] as const) {
          const key = getReadDraftQueryKey(project.id, { branch, path: at });
          if (draft) queryClient.setQueryData(key, draft);
          else queryClient.removeQueries({ queryKey: key });
        }
      });
    } catch (error) {
      if (listerShown !== undefined) onOpen(listerShown);
      throw error;
    } finally {
      await queryClient.invalidateQueries({
        queryKey: getListDraftsQueryKey(project.id, { branch }),
      });
    }
    if (listerShown !== undefined) onOpen(listerShown);
  };

  // A file moved or renamed from the explorer (F-deplacer): its text, with what its pane still had
  // to save, goes to a draft at its new path, and a draft deletes it at the old one. Open, the file
  // closes first, as for a deletion, and opens again at its new path, or at its old one if the
  // move is refused. The imports that name it are named again at its new place, and its own from
  // there, saved with it: the file open among those that import it closes and opens again too.
  const moveFile = async (from: string, to: string): Promise<MoveOutcome> => {
    const move = { from, to };
    const closePane = async () => {
      const gone = new Promise<void>((resolve) => paneGone.current.push(resolve));
      onClose();
      await gone;
    };
    const wasShown = from === path && paneShown;
    if (wasShown) await closePane();
    const importers = await importersOf(project.id, branch, move);
    const importerShown =
      !wasShown && paneShown && path !== undefined && importers.paths.includes(path)
        ? path
        : undefined;
    if (importerShown !== undefined) await closePane();
    let imports = 0;
    let files = 0;
    try {
      const theirs = await importRewrites(project.id, branch, importers.paths, move);
      const ran = await draftQueue(project.id, branch, from).move(async () => {
        const own = await ownRewrite(project.id, branch, move);
        const moved = await moveDraft(project.id, {
          branch,
          from,
          to,
          ...(own === undefined ? {} : { content: own.content }),
          ...(theirs.rewrites.length === 0 ? {} : { rewrites: theirs.rewrites }),
        });
        imports = theirs.imports + (own?.imports ?? 0);
        files = moved.rewritten.length + (own === undefined ? 0 : 1);
        for (const [file, draft] of [
          [from, moved.from],
          [to, moved.to],
          ...moved.rewritten.map((rewritten) => [rewritten.path, rewritten.draft] as const),
        ] as const) {
          const key = getReadDraftQueryKey(project.id, { branch, path: file });
          if (draft) queryClient.setQueryData(key, draft);
          else queryClient.removeQueries({ queryKey: key });
        }
      });
      if (!ran) throw new Error("A later write of the draft took the place of the move");
    } catch (error) {
      if (wasShown) onOpen(from);
      if (importerShown !== undefined) onOpen(importerShown);
      throw error;
    } finally {
      await queryClient.invalidateQueries({
        queryKey: getListDraftsQueryKey(project.id, { branch }),
      });
    }
    // Its new folder open in the tree, where its row shows.
    setExpanded((current) => new Set([...current, ...foldersAbove(to)]));
    if (wasShown) onOpen(to);
    if (importerShown !== undefined) onOpen(importerShown);
    return { imports, files, complete: importers.complete };
  };

  return (
    <div
      data-fills-screen
      className="grid h-[calc(100dvh-var(--header-h))] grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)] border-t"
      style={
        explorerWidth.width === undefined
          ? undefined
          : { gridTemplateColumns: `${explorerWidth.width}px minmax(0, 1fr)` }
      }
    >
      {statusSlot &&
        createPortal(
          <div
            role="group"
            aria-label={t("workspace.stateOf", { branch })}
            className="flex shrink-0 items-center gap-1.5 pointer-coarse:gap-3"
          >
            <ChecksStatus projectId={project.id} branch={branch} />
            <LockfileStatus projectId={project.id} branch={branch} />
            <MigrationsStatus
              projectId={project.id}
              branch={branch}
              asked={migration}
              onAsked={onMigration}
              onOpen={onOpen}
            />
            {devHere && <DevStatus project={project} environment={devHere} />}
          </div>,
          statusSlot,
        )}
      <nav aria-label={t("workspace.explorer")} className="relative flex min-h-0 flex-col border-r">
        <DrawerEdge
          label={t("workspace.explorerWidth")}
          size={explorerWidth}
          side="right"
          min={EXPLORER_MIN}
        />
        <div className="flex flex-col gap-2 border-b p-2">
          <div className="flex flex-col gap-1">
            {/* For the eye: the button says it, with the branch. */}
            <span aria-hidden className="text-xs font-medium text-muted-foreground">
              {t("common:fields.branch")}
            </span>
            <BranchMenu
              project={project}
              workspace={workspace}
              branch={branch}
              onBranch={onBranch}
            />
          </div>
          {protectedBy && (
            <p className="text-xs">{t("workspace.readOnly", { environment: protectedBy.name })}</p>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={list.length === 0 || protectedBy !== undefined}
            onClick={() => setChanges(true)}
          >
            <GitCommitHorizontal aria-hidden /> {t("workspace.changes", { count: list.length })}
          </Button>
          {drafts.isError && !paneSaysIt && (
            <p className="text-xs text-destructive">{draftsFailed}</p>
          )}
        </div>
        <Tabs.Root
          value={side}
          onValueChange={(next) => setSide(next as Side)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex shrink-0 items-center gap-1 border-b pr-1">
            <TabList
              label={t("workspace.panes")}
              tabs={SIDES.map((value) => ({ value, label: t(`workspace.sides.${value}`) }))}
              className="min-w-0 flex-1 border-b-0 px-1"
            />
            {side === "files" && (
              <IconButton
                label={t("workspace.elementsOnly")}
                aria-pressed={elementsOnly}
                className={cn(elementsOnly && "bg-accent text-accent-foreground")}
                onClick={() => setPreferences({ elementsOnly: !elementsOnly })}
              >
                <ListFilter aria-hidden />
              </IconButton>
            )}
            {side === "files" && (
              // It was only in the menu of the right click (test of 2026-12-15, K35), where it stays
              // on a touch screen: a third target of 44 px would cut « Rechercher » off.
              <IconButton
                label={t("create.file")}
                className="pointer-coarse:hidden"
                disabled={creationRefused}
                onClick={() => {
                  const folder = place ?? (path ? folderOf(path) : "");
                  const above = folder === "" ? [] : [...foldersAbove(folder), folder];
                  setExpanded((current) => new Set([...current, ...above]));
                  setNewFile({ folder });
                }}
              >
                <FilePlus aria-hidden />
              </IconButton>
            )}
            <IconButton
              label={t("create.workflow")}
              disabled={creationRefused}
              onClick={() => setCreating("workflow")}
            >
              <Plus aria-hidden />
            </IconButton>
          </div>
          {/* Both stay mounted: the tree keeps its place, the search its text and its lines. */}
          <Tabs.Panel
            ref={filesPanel}
            value="files"
            keepMounted
            tabIndex={-1}
            className="min-h-0 flex-1 overflow-auto outline-none"
          >
            <FileExplorer
              projectId={project.id}
              environments={project.environments}
              branch={branch}
              applications={project.applications}
              selected={path}
              marks={marks}
              errors={errors}
              elementPaths={elementPaths}
              expanded={expanded}
              onToggle={(folder, open) =>
                setExpanded((current) => {
                  const next = new Set(current);
                  if (open) next.add(folder);
                  else next.delete(folder);
                  return next;
                })
              }
              readOnly={creationRefused}
              newFile={newFile}
              onOpen={onOpen}
              onPlace={setPlace}
              onCreateFile={createFile}
              onCreateFolder={createFolder}
              onDeleteFile={deleteFile}
              onMoveFile={moveFile}
              onNewWorkflow={(folder) => {
                setPlace(folder);
                setCreating("workflow");
              }}
              onNewFunction={(folder) => {
                setPlace(folder);
                setCreating("function");
              }}
              onNewEvent={(folder) => {
                setPlace(folder);
                setCreating("event");
              }}
              onNewTable={(folder) => {
                setPlace(folder);
                setCreating("table");
              }}
              onMakeModule={(folder) => {
                setPlace(folder);
                setCreating("module");
              }}
            />
          </Tabs.Panel>
          <Tabs.Panel
            value="search"
            keepMounted
            tabIndex={-1}
            className="flex min-h-0 flex-1 flex-col outline-none"
          >
            <SearchPanel
              projectId={project.id}
              branch={branch}
              stamp={stamp}
              request={searchRequest}
              onOpen={onOpen}
            />
          </Tabs.Panel>
        </Tabs.Root>
      </nav>
      <section
        aria-label={test ? t("test.title") : t("common:nav.editor")}
        className="flex min-h-0 min-w-0 flex-col"
      >
        {test ? (
          <TestMode project={project} source={testSource} />
        ) : path && drafts.data ? (
          <PaneLife key={JSON.stringify([branch, path])} waiting={paneGone}>
            <FilePane
              key={`${branch}\u0000${path}`}
              project={project}
              branch={branch}
              path={path}
              summary={drafts.data.drafts.find((draft) => draft.path === path)}
              discarded={discards}
              readOnlyBranch={protectedBy ? t("workspace.protectedBranch") : undefined}
              languageServer={languageServer}
              at={at}
              onArrived={onArrived}
              onOpen={onOpen}
              onErrors={countErrors}
            />
          </PaneLife>
        ) : path ? (
          <div className="p-6">
            <QueryState query={drafts} loading={t("drafts.reading")} error={draftsFailed}>
              {() => null}
            </QueryState>
          </div>
        ) : (
          <EditorHome
            project={project}
            workspace={workspace}
            branch={branch}
            drafts={drafts.data?.drafts}
            draftsFailed={draftsFailed}
            protectedBy={protectedBy?.name}
            creationRefused={creationRefused}
            onBranch={onBranch}
            onChanges={() => setChanges(true)}
            onNewWorkflow={() => createFromHome("workflow")}
            onNewFunction={() => createFromHome("function")}
            onNewEvent={() => createFromHome("event")}
            onNewTable={() => createFromHome("table")}
            onRetire={(file) => setRetiring({ path: file, open: true })}
          />
        )}
      </section>
      {retiring && (
        <DeleteFileDialog
          projectId={project.id}
          environments={project.environments}
          applications={project.applications}
          path={retiring.path}
          branch={branch}
          kind={drafts.data?.drafts.find((draft) => draft.path === retiring.path)?.kind}
          open={retiring.open}
          onOpenChange={(open) => setRetiring({ ...retiring, open })}
          onDelete={deleteFile}
          onShow={(file, line) => {
            setRetiring({ ...retiring, open: false });
            onOpen(file, { line, character: 0 });
          }}
        />
      )}
      {drafts.data && (
        <ChangesDialog
          project={project}
          branch={branch}
          drafts={drafts.data}
          open={changes}
          onOpenChange={setChanges}
          onOpenFile={(file) => {
            setChanges(false);
            onOpen(file);
          }}
          onDiscarded={(file) => {
            if (file === path) setDiscards((count) => count + 1);
          }}
          typeErrors={errors}
        />
      )}
      {drafts.data &&
        (
          [
            ["workflow", NewWorkflowDialog],
            ["function", NewFunctionDialog],
            ["event", NewEventDialog],
            ["table", NewTableDialog],
            ["module", NewModuleDialog],
          ] as const
        ).map(([kind, NewDialog]) => (
          <NewDialog
            key={kind}
            projectId={project.id}
            branch={branch}
            folder={
              place ??
              (path ? folderOf(path) : fromHome && firstApi ? `apps/${firstApi.slug}/src` : "")
            }
            drafts={drafts.data}
            open={creating === kind}
            onOpenChange={(open) => {
              setCreating(open ? kind : undefined);
              if (!open) setFromHome(false);
            }}
            onCreated={(file) => {
              setCreating(undefined);
              setFromHome(false);
              onOpen(file);
            }}
          />
        ))}
    </div>
  );
}
