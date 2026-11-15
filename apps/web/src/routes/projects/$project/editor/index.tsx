import { Dialog } from "@base-ui/react/dialog";
import { createFileRoute, Link, useBlocker } from "@tanstack/react-router";
import { ArrowLeft, FileCode, RefreshCw, RotateCcw, Search } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { z } from "zod";

import { useGetRepository, useReadRepositoryFile } from "#src/api/generated/api";
import type { Project, Repository } from "#src/api/generated/api.schemas";
import { useProjectOf } from "#src/components/environment-state";
import type { Cursor, FileEditorHandle } from "#src/components/file-editor";
import { FileExplorer } from "#src/components/file-explorer";
import { LoadError, Loading, QueryState } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button, buttonVariants } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { IconButton } from "#src/components/ui/icon-button";
import { Select } from "#src/components/ui/select";
import {
  fileName,
  folderOf,
  foldersAbove,
  LANGUAGE_NAMES,
  languageOf,
  lineEndings,
  readOnlyReason,
} from "#src/lib/files";
import { countOf, sizeOf } from "#src/lib/format";
import { homeLink, projectEditorLink, projectLink, projectSettingsLink } from "#src/lib/links";
import { useWide } from "#src/lib/media";

// The editor comes with the first file opened, in a chunk of its own.
const FileEditor = lazy(() => import("#src/components/file-editor"));

export const Route = createFileRoute("/projects/$project/editor/")({
  validateSearch: z.object({
    branch: z.string().optional().catch(undefined),
    path: z.string().optional().catch(undefined),
  }),
  component: EditorPage,
});

/**
 * The editor of a project: the files of a branch in a tree, and the file open in CodeMirror.
 * What is typed stays in the page until the drafts come (ADR 0020, lot 1): leaving it asks first.
 * It needs a wide screen: on a narrower one, it says so.
 */
function EditorPage() {
  const params = Route.useParams();
  const search = Route.useSearch();
  const { projects, project } = useProjectOf(params.project);
  const wide = useWide();
  const missing = projects.data !== undefined && !project;
  return (
    <>
      <PageTitle parts={[search.path ? fileName(search.path) : "Éditeur", project?.name]} />
      <PageHeader
        crumbs={[
          {
            label: project?.name ?? (missing ? "Projet introuvable" : "Projet"),
            link: projectLink(params.project),
          },
          { label: "Éditeur" },
        ]}
      />
      {!wide ? (
        <PageBody width="narrow">
          <PageHeading>Éditeur</PageHeading>
          <p>
            À faire sur un écran plus large : l'éditeur demande au moins 1 024 pixels de large. La
            console, elle, reste disponible ici.
          </p>
        </PageBody>
      ) : project ? (
        // Another project, another editor: nothing typed in one shows in the other.
        <RepositoryGate
          key={project.id}
          project={project}
          branch={search.branch}
          path={search.path}
        />
      ) : (
        <PageBody width="form">
          <QueryState
            query={projects}
            loading="Chargement du projet…"
            error="Le projet n'a pas pu se charger."
          >
            {() => (
              <div className="flex flex-col items-start gap-3">
                <PageHeading>Projet introuvable</PageHeading>
                <p>Ce projet n'existe pas, ou plus.</p>
                <Link
                  {...homeLink()}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <ArrowLeft aria-hidden /> Revenir aux projets
                </Link>
              </div>
            )}
          </QueryState>
        </PageBody>
      )}
    </>
  );
}

/** The repository of the project, or why the editor cannot open it yet. */
function RepositoryGate({
  project,
  branch,
  path,
}: {
  project: Project;
  branch: string | undefined;
  path: string | undefined;
}) {
  const query = useGetRepository(project.id);
  const repository = query.data;
  if (repository === undefined) {
    return (
      <PageBody width="form">
        <QueryState
          query={query}
          loading="Chargement du dépôt…"
          error="Le dépôt n'a pas pu se lire : le serveur de l'outil n'a pas répondu."
        >
          {() => null}
        </QueryState>
      </PageBody>
    );
  }
  if (repository.createdAt === null) {
    return (
      <PageBody width="form" className="items-start">
        <PageHeading>Éditeur</PageHeading>
        <p>Ce projet n'a pas encore de dépôt : le code s'ouvre ici une fois qu'il en a un.</p>
        <Link
          {...projectSettingsLink(project.slug, "depot")}
          className={buttonVariants({ size: "sm" })}
        >
          Créer le dépôt
        </Link>
      </PageBody>
    );
  }
  if (repository.workspace === null) {
    return (
      <PageBody width="form">
        <LoadError onRetry={() => void query.refetch()}>
          Le serveur d'exécution ne répond pas : les fichiers ne se lisent pas pour l'instant.
        </LoadError>
      </PageBody>
    );
  }
  const workspace = repository.workspace;
  if (workspace.branches.length === 0) {
    return (
      <PageBody width="form">
        <PageHeading>Éditeur</PageHeading>
        <p>Le dépôt est vide : il n'a encore aucune branche.</p>
      </PageBody>
    );
  }
  const shown = branch ?? workspace.defaultBranch;
  if (!workspace.branches.some((known) => known.name === shown)) {
    return (
      <PageBody width="form" className="items-start">
        <PageHeading>Branche introuvable</PageHeading>
        <p>
          La branche <code className="font-mono">{shown}</code> n'existe pas, ou plus.
        </p>
        <Link
          {...projectEditorLink(project.slug)}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Ouvrir {workspace.defaultBranch}
        </Link>
      </PageBody>
    );
  }
  return <EditorWorkspace project={project} repository={repository} branch={shown} path={path} />;
}

/** Where a file's text, changed in the page, is kept: by branch and path. */
const keyOf = (branch: string, path: string) => `${branch}\u0000${path}`;

function EditorWorkspace({
  project,
  repository,
  branch,
  path,
}: {
  project: Project;
  repository: Repository;
  branch: string;
  path: string | undefined;
}) {
  const navigate = Route.useNavigate();
  const [edits, setEdits] = useState(() => new Map<string, string>());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(path ? foldersAbove(path) : []),
  );
  const branchId = useId();

  // The folders of a file opened, open in the tree: once per file, so that one can close them.
  const [openedFor, setOpenedFor] = useState(path);
  if (path !== openedFor) {
    setOpenedFor(path);
    if (path) {
      const missing = foldersAbove(path).filter((folder) => !expanded.has(folder));
      if (missing.length > 0) setExpanded(new Set([...expanded, ...missing]));
    }
  }

  // Leaving the editor with changes asks first; another file or branch stays in the page.
  const dirty = useRef(false);
  useEffect(() => {
    dirty.current = edits.size > 0;
  });
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => dirty.current && current.pathname !== next.pathname,
    enableBeforeUnload: () => dirty.current,
    withResolver: true,
  });

  const prefix = keyOf(branch, "");
  const modified = new Set(
    [...edits.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length)),
  );

  const setEdit = (file: string, text: string | undefined) =>
    setEdits((all) => {
      const next = new Map(all);
      if (text === undefined) next.delete(keyOf(branch, file));
      else next.set(keyOf(branch, file), text);
      return next;
    });

  const branches = repository.workspace!.branches;
  return (
    <div className="grid h-[calc(100dvh-var(--header-h))] grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)] border-t">
      <nav aria-label="Explorateur" className="flex min-h-0 flex-col border-r">
        <div className="flex flex-col gap-1 border-b p-2">
          <label htmlFor={branchId} className="text-xs font-medium text-muted-foreground">
            Branche
          </label>
          <Select
            id={branchId}
            value={branch}
            className="font-mono"
            onChange={(event) =>
              void navigate({
                search: (previous) => ({ ...previous, branch: event.target.value }),
              })
            }
          >
            {branches.map((known) => (
              <option key={known.name} value={known.name}>
                {known.name}
                {known.name === repository.workspace!.defaultBranch ? " (par défaut)" : ""}
              </option>
            ))}
          </Select>
          {repository.remote === null && (
            <p className="text-xs text-status-waiting">
              Sans dépôt distant : le code n'existe que dans le serveur d'exécution.
            </p>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <FileExplorer
            projectId={project.id}
            branch={branch}
            selected={path}
            modified={modified}
            expanded={expanded}
            onToggle={(folder, open) =>
              setExpanded((current) => {
                const next = new Set(current);
                if (open) next.add(folder);
                else next.delete(folder);
                return next;
              })
            }
            onOpen={(entry) =>
              void navigate({ search: (previous) => ({ ...previous, path: entry.path }) })
            }
          />
        </div>
      </nav>
      <section aria-label="Éditeur" className="flex min-h-0 min-w-0 flex-col">
        {path ? (
          <FilePane
            key={keyOf(branch, path)}
            project={project}
            branch={branch}
            path={path}
            edited={edits.get(keyOf(branch, path))}
            onEdit={(text) => setEdit(path, text)}
          />
        ) : (
          <EditorHome project={project} branch={branch} modified={[...modified].toSorted()} />
        )}
      </section>
      <DialogShell
        alert
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open) blocker.reset?.();
        }}
        className="max-w-[27.5rem] p-5"
      >
        <div className="flex flex-col gap-4">
          <Dialog.Title className="text-base font-semibold">Quitter l'éditeur ?</Dialog.Title>
          <Dialog.Description className="text-sm">
            {countOf(edits.size, "fichier modifié", "fichiers modifiés")} dans cette page : les
            brouillons n'existent pas encore, et ces modifications seront perdues.
          </Dialog.Description>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => blocker.reset?.()}>
              Rester
            </Button>
            <Button variant="destructive" onClick={() => blocker.proceed?.()}>
              Quitter sans les garder
            </Button>
          </div>
        </div>
      </DialogShell>
    </div>
  );
}

function EditorHome({
  project,
  branch,
  modified,
}: {
  project: Project;
  branch: string;
  modified: string[];
}) {
  return (
    <div className="flex flex-col gap-4 p-6">
      <PageHeading>Éditeur</PageHeading>
      <p className="text-sm text-muted-foreground">
        Aucun fichier ouvert : choisissez-en un dans l'explorateur.
      </p>
      {modified.length > 0 && (
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Modifiés dans cette page</h2>
          <ul className="flex flex-col gap-1 text-sm">
            {modified.map((file) => (
              <li key={file}>
                <Link
                  {...projectEditorLink(project.slug, { branch, path: file })}
                  className="font-mono underline-offset-4 hover:underline"
                >
                  {file}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** A file of the branch: read, shown in the editor, changed in the page. */
function FilePane({
  project,
  branch,
  path,
  edited,
  onEdit,
}: {
  project: Project;
  branch: string;
  path: string;
  /** Its text as changed in the page; undefined while unchanged. */
  edited: string | undefined;
  /** Undefined: back to the text read. */
  onEdit: (text: string | undefined) => void;
}) {
  const titleId = useId();
  const query = useReadRepositoryFile(
    project.id,
    { branch, path },
    { query: { staleTime: 30_000 } },
  );
  const [cursor, setCursor] = useState<Cursor>({ line: 1, column: 1 });
  const handle = useRef<FileEditorHandle | null>(null);
  const language = languageOf(path);
  const file = query.data;
  const readOnly = readOnlyReason(path);
  const text = edited ?? file?.content ?? "";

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
      {edited !== undefined && (
        <Button variant="ghost" size="sm" onClick={() => onEdit(undefined)}>
          <RotateCcw aria-hidden /> Rétablir
        </Button>
      )}
      {file?.encoding === "utf-8" && (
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

  const error = query.error as (Error & { status?: number }) | null;
  if (!file) {
    return (
      <>
        {header}
        <div className="p-6">
          {query.isPending ? (
            <Loading>Lecture du fichier…</Loading>
          ) : error?.status === 404 ? (
            <p>Ce fichier n'existe pas sur la branche {branch}, ou plus.</p>
          ) : error?.status === 413 ? (
            <p>Ce fichier est trop gros pour l'éditeur : plus de 2 Mo.</p>
          ) : (
            <LoadError onRetry={() => void query.refetch()}>{repositoryRefusal(error)}</LoadError>
          )}
        </div>
      </>
    );
  }

  if (file.encoding === "binary") {
    return (
      <>
        {header}
        <p className="p-6">
          Fichier binaire ({sizeOf(file.size)}) : il ne s'ouvre pas dans l'éditeur.
        </p>
      </>
    );
  }

  const lines = text.split("\n").length;
  return (
    <>
      {header}
      {readOnly !== undefined && (
        <p className="border-b bg-muted/50 px-4 py-1.5 text-sm">Lecture seule : {readOnly}.</p>
      )}
      {edited !== undefined && (
        <p
          role="status"
          className="border-b border-status-waiting/40 bg-status-waiting/10 px-4 py-1.5 text-sm"
        >
          Modifié dans cette page : les brouillons arrivent bientôt, et ces modifications se perdent
          en quittant l'éditeur.
        </p>
      )}
      <div className="min-h-0 flex-1 [--code-leading:1.5] [--code-size:0.8125rem]">
        <Suspense fallback={<Loading>Chargement de l'éditeur…</Loading>}>
          <FileEditor
            fileKey={`${branch}\u0000${path}`}
            text={text}
            language={language}
            readOnly={readOnly !== undefined}
            labelledBy={titleId}
            onChange={(next) => onEdit(next === file.content ? undefined : next)}
            onCursor={setCursor}
            onReady={(ready) => {
              handle.current = ready;
            }}
          />
        </Suspense>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-1 font-mono text-xs text-muted-foreground">
        <span>{LANGUAGE_NAMES[language]}</span>
        <span>UTF-8 · {lineEndings(text)}</span>
        <span>
          Ln {cursor.line}, Col {cursor.column}
        </span>
        <span>{countOf(lines, "ligne")}</span>
        <span className="ml-auto" title={file.commit}>
          lu à {file.commit.slice(0, 7)}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-xs"
          onClick={() => void query.refetch()}
        >
          <RefreshCw aria-hidden /> Relire
        </Button>
      </div>
    </>
  );
}
