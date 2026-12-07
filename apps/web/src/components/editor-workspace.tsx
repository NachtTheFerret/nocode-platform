import { Tabs } from "@base-ui/react/tabs";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { GitCommitHorizontal, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  saveDrafts,
  useListDrafts,
} from "#src/api/generated/api";
import type { Project, Repository } from "#src/api/generated/api.schemas";
import { BranchMenu } from "#src/components/branch-menu";
import { ChangesDialog } from "#src/components/changes-dialog";
import { ChecksStatus } from "#src/components/checks-status";
import { ElementIndexPanel } from "#src/components/element-index";
import { type DraftMark, FileExplorer } from "#src/components/file-explorer";
import { FilePane } from "#src/components/file-pane";
import { QueryState } from "#src/components/load-state";
import { NewWorkflowDialog } from "#src/components/new-workflow-dialog";
import { PageHeading } from "#src/components/page-heading";
import { repositoryRefusal } from "#src/components/repository-settings";
import { SearchPanel, type SearchRequest } from "#src/components/search-panel";
import { TestMode } from "#src/components/test-mode/test-mode";
import { Button } from "#src/components/ui/button";
import { DrawerEdge, useDrawerWidth } from "#src/components/ui/drawer-edge";
import { IconButton } from "#src/components/ui/icon-button";
import { TabList } from "#src/components/ui/page-tabs";
import { textLink } from "#src/components/ui/text-link";
import type { CodeTarget } from "#src/components/use-code-commands";
import { LANGUAGE_IDS, useLanguageServer } from "#src/components/use-language-server";
import { folderOf, foldersAbove, languageOf } from "#src/lib/files";
import { KEYMAP, useShortcut } from "#src/lib/keymap";
import { projectEditorLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

const WORDS = { added: "ajouté", modified: "modifié", deleted: "supprimé" } as const;

/** What the lower part of the explorer shows: the tree of the files, or the search in them. */
/** The narrowest the explorer gets: its own width at the least, 14 rem. */
const EXPLORER_MIN = 224;

type Side = "files" | "search";
const SIDES: { value: Side; label: string }[] = [
  { value: "files", label: "Fichiers" },
  { value: "search", label: "Rechercher" },
];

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
  onOpen,
  onArrived,
  onBranch,
}: {
  project: Project;
  repository: Repository;
  branch: string;
  path: string | undefined;
  /** Where the caret goes in the file open. */
  at?: CodeTarget | undefined;
  /** The test mode in place of the file open (ADR 0020). */
  test?: boolean;
  onOpen: (path: string, at?: CodeTarget) => void;
  /** The caret went to `at`. */
  onArrived?: () => void;
  onBranch: (branch: string) => void;
}) {
  const drafts = useListDrafts(project.id, { branch }, { query: { staleTime: 10_000 } });
  const queryClient = useQueryClient();
  // `apps` open from the start: the applications are what one comes to the editor for.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(["apps", ...(path ? foldersAbove(path) : [])]),
  );
  const [changes, setChanges] = useState(false);
  const [creating, setCreating] = useState(false);
  // The folder of the row last gone to in the tree: where a new element goes, before that of
  // the file open.
  const [place, setPlace] = useState<string>();
  // Each draft of the open file given up in Changements: the pane shows the file as read again.
  const [discards, setDiscards] = useState(0);
  const [side, setSide] = useState<Side>("files");
  // The width given to the explorer, kept in this browser as the drawers' are (F-deplacer).
  const explorerWidth = useDrawerWidth("explorer");
  const [searchRequest, setSearchRequest] = useState<SearchRequest>();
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
    ? `Les brouillons de la branche n'ont pas pu se lire. ${repositoryRefusal(drafts.error)}`
    : undefined;
  const paneSaysIt = Boolean(path) && !test && drafts.data === undefined;
  const creationRefused = drafts.data === undefined || protectedBy !== undefined;

  // An empty file, as a draft that creates it from the head the drafts were read at: the API
  // refuses it if the branch, or a draft, has it since. Then it opens, as a new workflow does.
  const createFile = async (file: string) => {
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
    onOpen(file);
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
      <nav aria-label="Explorateur" className="relative flex min-h-0 flex-col border-r">
        <DrawerEdge
          label="Largeur de l'explorateur"
          size={explorerWidth}
          side="right"
          min={EXPLORER_MIN}
        />
        <div className="flex flex-col gap-2 border-b p-2">
          <div className="flex flex-col gap-1">
            {/* For the eye: the button says it, with the branch. */}
            <span aria-hidden className="text-xs font-medium text-muted-foreground">
              Branche
            </span>
            <BranchMenu
              project={project}
              workspace={workspace}
              branch={branch}
              onBranch={onBranch}
            />
          </div>
          {protectedBy && (
            <p className="text-xs">Lecture seule : branche protégée ({protectedBy.name}).</p>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={list.length === 0 || protectedBy !== undefined}
            onClick={() => setChanges(true)}
          >
            <GitCommitHorizontal aria-hidden /> Changements · {list.length}
          </Button>
          <ChecksStatus projectId={project.id} branch={branch} />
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
              label="Volets de l'explorateur"
              tabs={SIDES}
              className="min-w-0 flex-1 border-b-0 px-1"
            />
            <IconButton
              label="Nouveau workflow"
              disabled={creationRefused}
              onClick={() => setCreating(true)}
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
              branch={branch}
              applications={project.applications}
              selected={path}
              marks={marks}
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
              onOpen={onOpen}
              onPlace={setPlace}
              onCreateFile={createFile}
              onNewWorkflow={(folder) => {
                setPlace(folder);
                setCreating(true);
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
        aria-label={test ? "Mode test" : "Éditeur"}
        className="flex min-h-0 min-w-0 flex-col"
      >
        {test ? (
          <TestMode project={project} />
        ) : path && drafts.data ? (
          <FilePane
            key={`${branch}\u0000${path}`}
            project={project}
            branch={branch}
            path={path}
            summary={drafts.data.drafts.find((draft) => draft.path === path)}
            discarded={discards}
            readOnlyBranch={protectedBy ? "branche protégée" : undefined}
            languageServer={languageServer}
            at={at}
            onArrived={onArrived}
            onOpen={onOpen}
          />
        ) : path ? (
          <div className="p-6">
            <QueryState query={drafts} loading="Lecture des brouillons…" error={draftsFailed}>
              {() => null}
            </QueryState>
          </div>
        ) : (
          // A page to read, in a column in the middle of the pane.
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-6">
            <PageHeading>Éditeur</PageHeading>
            <p className="text-sm text-muted-foreground">
              Aucun fichier ouvert : choisissez-en un dans l'explorateur.
            </p>
            <ElementIndexPanel project={project} branch={branch} />
            {list.length > 0 && (
              <div className="flex flex-col gap-2">
                <h2 className="text-sm font-semibold">Brouillons sur {branch}</h2>
                <ul className="flex flex-col gap-1 text-sm">
                  {list.map((draft) => (
                    <li key={draft.path}>
                      <Link
                        {...projectEditorLink(project.slug, { branch, path: draft.path })}
                        className={cn("font-mono", textLink)}
                      >
                        {draft.path}
                      </Link>{" "}
                      <span className="text-muted-foreground">
                        {WORDS[draft.kind]}
                        {draft.stale
                          ? ", à fusionner"
                          : draft.conflicted
                            ? ", conflits à résoudre"
                            : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>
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
        />
      )}
      {drafts.data && (
        <NewWorkflowDialog
          projectId={project.id}
          branch={branch}
          folder={place ?? (path ? folderOf(path) : "")}
          drafts={drafts.data}
          open={creating}
          onOpenChange={setCreating}
          onCreated={(file) => {
            setCreating(false);
            onOpen(file);
          }}
        />
      )}
    </div>
  );
}
