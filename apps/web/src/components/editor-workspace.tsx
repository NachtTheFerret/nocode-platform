import { Link } from "@tanstack/react-router";
import { GitCommitHorizontal } from "lucide-react";
import { useId, useState } from "react";

import { useListDrafts } from "#src/api/generated/api";
import type { Project, Repository } from "#src/api/generated/api.schemas";
import { ChangesDialog } from "#src/components/changes-dialog";
import { ChecksStatus } from "#src/components/checks-status";
import { ElementIndexPanel } from "#src/components/element-index";
import { type DraftMark, FileExplorer } from "#src/components/file-explorer";
import { FilePane } from "#src/components/file-pane";
import { QueryState } from "#src/components/load-state";
import { PageHeading } from "#src/components/page-heading";
import { repositoryRefusal } from "#src/components/repository-settings";
import { TestMode } from "#src/components/test-mode/test-mode";
import { Button } from "#src/components/ui/button";
import { Select } from "#src/components/ui/select";
import { textLink } from "#src/components/ui/text-link";
import type { CodeTarget } from "#src/components/use-code-commands";
import { LANGUAGE_IDS, useLanguageServer } from "#src/components/use-language-server";
import { foldersAbove, languageOf } from "#src/lib/files";
import { projectEditorLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

const WORDS = { added: "ajouté", modified: "modifié", deleted: "supprimé" } as const;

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
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(path ? foldersAbove(path) : []),
  );
  const [changes, setChanges] = useState(false);
  // Each draft of the open file given up in Changements: the pane shows the file as read again.
  const [discards, setDiscards] = useState(0);
  const branchId = useId();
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
  const workspace = repository.workspace!;
  // A protected environment's branch: read only, as git hosts make it.
  const protectedBy = project.environments.find(
    (environment) => environment.protected && environment.branch === branch,
  );
  const protectedNames = new Set(
    project.environments
      .filter((environment) => environment.protected && environment.branch !== null)
      .map((environment) => environment.branch),
  );
  // A file opens once the drafts are read, as what is typed before would be saved over its draft:
  // until then, the pane says why it waits, and the explorer need not.
  const draftsFailed = drafts.isError
    ? `Les brouillons de la branche n'ont pas pu se lire. ${repositoryRefusal(drafts.error)}`
    : undefined;
  const paneSaysIt = Boolean(path) && !test && drafts.data === undefined;
  return (
    <div
      data-fills-screen
      className="grid h-[calc(100dvh-var(--header-h))] grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)] border-t"
    >
      <nav aria-label="Explorateur" className="flex min-h-0 flex-col border-r">
        <div className="flex flex-col gap-2 border-b p-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={branchId} className="text-xs font-medium text-muted-foreground">
              Branche
            </label>
            <Select
              id={branchId}
              value={branch}
              className="font-mono"
              onChange={(event) => onBranch(event.target.value)}
            >
              {workspace.branches.map((known) => {
                const notes = [
                  known.name === workspace.defaultBranch ? "par défaut" : undefined,
                  protectedNames.has(known.name) ? "protégée" : undefined,
                ].filter((note) => note !== undefined);
                return (
                  <option key={known.name} value={known.name}>
                    {notes.length > 0 ? `${known.name} (${notes.join(", ")})` : known.name}
                  </option>
                );
              })}
            </Select>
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
        <div className="min-h-0 flex-1 overflow-auto">
          <FileExplorer
            projectId={project.id}
            branch={branch}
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
            onOpen={onOpen}
          />
        </div>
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
    </div>
  );
}
