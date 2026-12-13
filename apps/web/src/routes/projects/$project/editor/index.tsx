import { createFileRoute, Link } from "@tanstack/react-router";
import { FolderGit2, Monitor, Play, SearchX, ServerOff, X } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { z } from "zod";

import { useGetRepository, useReadElementIndex } from "#src/api/generated/api";
import type { ElementIndexElementsItem, Project } from "#src/api/generated/api.schemas";
import { EditorWorkspace } from "#src/components/editor-workspace";
import { useProjectOf } from "#src/components/environment-state";
import { Loading, MissingProject, PageLoadError, PageState } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { HeaderAction, PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useLocalState } from "#src/components/project-status";
import { useTestedEnvironment } from "#src/components/test-mode/test-mode";
import { buttonVariants } from "#src/components/ui/button";
import { InlineCode } from "#src/components/ui/inline-code";
import { Separator } from "#src/components/ui/separator";
import type { CodeTarget } from "#src/components/use-code-commands";
import { fileName } from "#src/lib/files";
import { projectEditorLink, projectSettingsLink } from "#src/lib/links";
import { useWide } from "#src/lib/media";
import { testable, untestable } from "#src/lib/test-mode";

export const Route = createFileRoute("/projects/$project/editor/")({
  validateSearch: z.object({
    branch: z.string().optional().catch(undefined),
    path: z.string().optional().catch(undefined),
    /** The test mode: the environment of the console, Local or Dev, driven from the editor. */
    test: z.boolean().optional().catch(undefined),
    /** A workflow to open, by its slug: the file of its newest version in the branch. */
    workflow: z.string().optional().catch(undefined),
    /** A table to open, by its name in Postgres: its file, at the column asked if there is one. */
    table: z.string().optional().catch(undefined),
    tableColumn: z.string().optional().catch(undefined),
    /** Where the caret goes in the file opened: a line, and a column of it, from 1. */
    line: z.number().int().positive().optional().catch(undefined),
    column: z.number().int().positive().optional().catch(undefined),
  }),
  component: EditorPage,
});

/**
 * The editor of a project: the files of a branch in a tree, and the file open in CodeMirror.
 * What is typed is saved as a draft of the branch, which the Changements dialog commits.
 * It needs a wide screen: on a narrower one, it says so.
 */
function EditorPage() {
  const params = Route.useParams();
  const search = Route.useSearch();
  const { projects, project, missing } = useProjectOf(params.project);
  const wide = useWide();
  // The test mode runs on the environment of the console, Local or Dev (ADR 0020, revised on
  // 2026-12-09): off elsewhere, and on a Local this browser has not linked or that does not answer.
  // Leaving it never is.
  const environment = useTestedEnvironment(project);
  const local = useLocalState(project, wide && environment?.readByBrowser === true);
  // Where the editor shows the state of its branch: in the header, beside that of the project.
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  const why = !environment
    ? "Ce projet n'a pas d'environnement à tester."
    : !testable(environment)
      ? untestable(environment)
      : local.kind === "unlinked"
        ? "Reliez votre projet local pour tester : ce navigateur n'a pas encore sa clé."
        : local.kind === "off"
          ? "Lancez Local (pnpm dev) pour tester."
          : undefined;
  return (
    <>
      <PageTitle parts={[search.path ? fileName(search.path) : "Éditeur", project?.name]} />
      <PageHeader
        local={wide}
        crumbs={[
          projectCrumb(params.project, { project, missing }),
          { label: "Éditeur" },
          ...(search.test
            ? [{ label: environment ? `Mode test · ${environment.name}` : "Mode test" }]
            : []),
        ]}
        actions={
          project &&
          wide && (
            <>
              <div ref={setStatusSlot} className="contents" />
              {/* The badges of the project and the branch on one side, what acts on the other. */}
              <Separator
                orientation="vertical"
                className="data-vertical:h-5 data-vertical:self-center"
              />
              <HeaderAction
                icon={search.test ? <X aria-hidden /> : <Play aria-hidden />}
                label={search.test ? "Quitter le mode test" : "Tester"}
                // The branch and the file stay; a search value left undefined is not written.
                link={projectEditorLink(project.slug, {
                  ...search,
                  test: search.test ? undefined : true,
                })}
                unavailable={search.test ? undefined : why}
              />
            </>
          )
        }
      />
      {!wide ? (
        <PageState icon={Monitor} heading={<PageHeading>Éditeur</PageHeading>}>
          <p>
            À faire sur un écran plus large : l'éditeur demande au moins 1 024 pixels de large. La
            console, elle, reste disponible ici.
          </p>
        </PageState>
      ) : project ? (
        // Another project, another editor: nothing typed in one shows in the other.
        <RepositoryGate
          key={project.id}
          project={project}
          branch={search.branch}
          path={search.path}
          at={
            search.line === undefined
              ? undefined
              : { line: search.line, character: (search.column ?? 1) - 1 }
          }
          asked={askedOf(search)}
          test={search.test === true}
          statusSlot={statusSlot}
        />
      ) : (
        // No heading while the projects load: the editor's own comes with the project.
        <MissingProject query={projects} width="form" />
      )}
    </>
  );
}

/** The repository of the project, or why the editor cannot open it yet. */
function RepositoryGate({
  project,
  branch,
  path,
  at,
  asked,
  test,
  statusSlot,
}: {
  project: Project;
  branch: string | undefined;
  path: string | undefined;
  at: CodeTarget | undefined;
  asked: Asked | undefined;
  test: boolean;
  statusSlot: HTMLElement | null;
}) {
  const navigate = Route.useNavigate();
  const query = useGetRepository(project.id);
  const repository = query.data;
  const heading = <PageHeading>Éditeur</PageHeading>;
  if (repository === undefined) {
    return query.isPending ? (
      <PageBody width="form">
        <Loading>Chargement du dépôt…</Loading>
      </PageBody>
    ) : (
      <PageLoadError heading={heading} onRetry={() => void query.refetch()}>
        Le dépôt n'a pas pu se lire : le serveur de l'outil n'a pas répondu.
      </PageLoadError>
    );
  }
  if (repository.createdAt === null) {
    return (
      <PageState
        icon={FolderGit2}
        heading={heading}
        actions={
          <Link {...projectSettingsLink(project.slug, "repository")} className={buttonVariants()}>
            Créer le dépôt
          </Link>
        }
      >
        <p>Ce projet n'a pas encore de dépôt : le code s'ouvre ici une fois qu'il en a un.</p>
      </PageState>
    );
  }
  if (repository.workspace === null) {
    return (
      <PageLoadError icon={ServerOff} heading={heading} onRetry={() => void query.refetch()}>
        Le serveur d'exécution ne répond pas : les fichiers ne se lisent pas pour l'instant.
      </PageLoadError>
    );
  }
  const workspace = repository.workspace;
  if (workspace.branches.length === 0) {
    return (
      <PageState icon={FolderGit2} heading={heading}>
        <p>Le dépôt est vide : il n'a encore aucune branche.</p>
      </PageState>
    );
  }
  const has = (name: string) => workspace.branches.some((known) => known.name === name);
  // The work is done on Local's branch, `dev` (ADR 0020): Production protects the default
  // branch, where nothing is written. A repository without it opens on its default branch.
  const local = project.environments.find((environment) => environment.readByBrowser)?.branch;
  const start = local != null && has(local) ? local : workspace.defaultBranch;
  const shown = branch ?? start;
  if (!has(shown)) {
    // The way out stays in the test mode, as the page was.
    const keep = test ? { test: true } : {};
    return (
      <PageState
        icon={SearchX}
        heading={<PageHeading>Branche introuvable</PageHeading>}
        actions={
          has(start) ? (
            <Link {...projectEditorLink(project.slug, keep)} className={buttonVariants()}>
              Ouvrir {start}
            </Link>
          ) : (
            // Without its default branch, the editor would open the page it is on: the branches
            // there are, each a way in.
            <ul aria-label="Branches du dépôt" className="flex flex-wrap justify-center gap-2">
              {workspace.branches.map((known) => (
                <li key={known.name}>
                  <Link
                    {...projectEditorLink(project.slug, { branch: known.name, ...keep })}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    <span className="font-mono">{known.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      >
        {shown === workspace.defaultBranch ? (
          <p>
            La branche par défaut du dépôt, <InlineCode>{shown}</InlineCode>, n'existe pas, ou plus.
          </p>
        ) : (
          <>
            <p>
              La branche <InlineCode>{shown}</InlineCode> n'existe pas, ou plus.
            </p>
            {!has(workspace.defaultBranch) && (
              <p>
                La branche par défaut du dépôt, <InlineCode>{workspace.defaultBranch}</InlineCode>,
                n'existe pas non plus.
              </p>
            )}
          </>
        )}
        {!has(workspace.defaultBranch) && <p>Ouvrez l'une des branches du dépôt :</p>}
      </PageState>
    );
  }
  if (asked !== undefined && path === undefined) {
    return (
      <ElementFile
        project={project}
        branch={shown}
        asked={asked}
        onFound={(file, line) =>
          void navigate({
            search: (previous) => ({
              ...previous,
              workflow: undefined,
              table: undefined,
              tableColumn: undefined,
              path: file,
              ...(line !== undefined && { line, column: undefined }),
            }),
            replace: true,
          })
        }
      />
    );
  }
  return (
    <EditorWorkspace
      project={project}
      repository={repository}
      branch={shown}
      path={path}
      at={at}
      test={test}
      statusSlot={statusSlot}
      onOpen={(file, place) =>
        void navigate({
          search: (previous) => ({
            ...previous,
            path: file,
            line: place?.line,
            column: place === undefined ? undefined : place.character + 1,
          }),
        })
      }
      onClose={() =>
        void navigate({
          search: (previous) => ({
            ...previous,
            path: undefined,
            line: undefined,
            column: undefined,
          }),
        })
      }
      // The caret is there: the address forgets the place, which Back or a reload would not ask
      // again.
      onArrived={() =>
        void navigate({
          search: (previous) => ({ ...previous, line: undefined, column: undefined }),
          replace: true,
        })
      }
      onBranch={(name) => void navigate({ search: (previous) => ({ ...previous, branch: name }) })}
    />
  );
}

/** What a link of the console asks the editor to open, by its name: a workflow, or a table. */
type Asked =
  | { kind: "workflow"; slug: string }
  | { kind: "table"; name: string; column: string | undefined };

function askedOf(search: {
  workflow?: string | undefined;
  table?: string | undefined;
  tableColumn?: string | undefined;
}): Asked | undefined {
  if (search.workflow !== undefined) return { kind: "workflow", slug: search.workflow };
  if (search.table !== undefined) {
    return { kind: "table", name: search.table, column: search.tableColumn };
  }
  return undefined;
}

/** A name of the code as Postgres has it, as Drizzle's `casing` writes it: `productId`, `product_id`. */
const snakeCase = (name: string) =>
  (
    name
      .replace(/['\u2019]/g, "")
      .match(/[\d\p{Ll}\p{Lo}]+|[\p{Lu}]+(?![\p{Ll}\p{Lo}])|[\p{Lu}][\d\p{Ll}\p{Lo}]+/gu) ?? []
  )
    .map((word) => word.toLowerCase())
    .join("_");

/**
 * Where an element asked is in a branch: the file of a workflow's newest version, or of a table, at
 * the line of the column asked (its table's line when the code has no such column).
 */
function placeIn(elements: readonly ElementIndexElementsItem[], asked: Asked) {
  if (asked.kind === "workflow") {
    const newest = elements
      .flatMap((element) =>
        element.kind === "workflow" && element.slug === asked.slug ? [element] : [],
      )
      .toSorted((a, b) => b.version - a.version)
      .at(0);
    return newest && { path: newest.path, line: undefined };
  }
  const table = elements
    .flatMap((element) =>
      element.kind === "table" && element.name === asked.name ? [element] : [],
    )
    .at(0);
  if (!table) return undefined;
  // The code names a column as it likes; the console, as Postgres does.
  const column = table.columns.find(
    (item) => item.name === asked.column || snakeCase(item.name) === asked.column,
  );
  return { path: table.path, line: (column ?? table).at.line };
}

/**
 * The file of an element asked by its name (a link of the console), as the index of the branch
 * finds it: the editor opens it in place of the address that asked, at the line asked. Not in the
 * branch, it says so.
 */
function ElementFile({
  project,
  branch,
  asked,
  onFound,
}: {
  project: Project;
  branch: string;
  asked: Asked;
  onFound: (path: string, line: number | undefined) => void;
}) {
  const index = useReadElementIndex(project.id, { branch }, { query: { staleTime: 30_000 } });
  const place = index.data && placeIn(index.data.elements, asked);
  const file = place?.path;
  const line = place?.line;
  // Once: the caller's handler is new at each render, the place is not.
  const found = useEffectEvent(onFound);
  useEffect(() => {
    if (file !== undefined) {
      found(file, line);
    }
  }, [file, line]);
  const workflow = asked.kind === "workflow";
  const name = workflow ? asked.slug : asked.name;
  const editor = (
    <Link {...projectEditorLink(project.slug, { branch })} className={buttonVariants()}>
      Ouvrir l'éditeur
    </Link>
  );
  if (index.data && file === undefined) {
    return (
      <PageState
        icon={SearchX}
        heading={
          <PageHeading>{workflow ? "Workflow introuvable" : "Table introuvable"}</PageHeading>
        }
        actions={editor}
      >
        <p>
          {workflow ? "Le workflow" : "La table"} <InlineCode>{name}</InlineCode> n'est pas dans la
          branche <InlineCode>{branch}</InlineCode>.
        </p>
      </PageState>
    );
  }
  if (!index.data && index.isError) {
    return (
      <PageLoadError
        heading={<PageHeading>Éditeur</PageHeading>}
        onRetry={() => void index.refetch()}
      >
        Les éléments de la branche n'ont pas pu se lire : le fichier de{" "}
        {workflow ? "" : "la table "}
        {name} ne se trouve pas.
      </PageLoadError>
    );
  }
  return (
    <PageBody width="form">
      <Loading>
        Recherche {workflow ? "du workflow" : "de la table"} {name}…
      </Loading>
    </PageBody>
  );
}
