import { createFileRoute, Link } from "@tanstack/react-router";
import { FolderGit2, Monitor, Play, SearchX, ServerOff, X } from "lucide-react";
import { z } from "zod";

import { useGetRepository } from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { EditorWorkspace } from "#src/components/editor-workspace";
import { useProjectOf } from "#src/components/environment-state";
import { Loading, MissingProject, PageLoadError, PageState } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { HeaderAction, PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useLocalState } from "#src/components/project-status";
import { buttonVariants } from "#src/components/ui/button";
import { InlineCode } from "#src/components/ui/inline-code";
import { fileName } from "#src/lib/files";
import { projectEditorLink, projectSettingsLink } from "#src/lib/links";
import { useWide } from "#src/lib/media";

export const Route = createFileRoute("/projects/$project/editor/")({
  validateSearch: z.object({
    branch: z.string().optional().catch(undefined),
    path: z.string().optional().catch(undefined),
    /** The test mode: Local, driven from the editor (ADR 0020). */
    test: z.boolean().optional().catch(undefined),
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
  // The test mode runs on Local: off while Local does not answer. Leaving it never is.
  const local = useLocalState(project, wide);
  return (
    <>
      <PageTitle parts={[search.path ? fileName(search.path) : "Éditeur", project?.name]} />
      <PageHeader
        local={wide}
        crumbs={[
          projectCrumb(params.project, { project, missing }),
          { label: "Éditeur" },
          ...(search.test ? [{ label: "Mode test" }] : []),
        ]}
        actions={
          project &&
          wide && (
            <HeaderAction
              icon={search.test ? <X aria-hidden /> : <Play aria-hidden />}
              label={search.test ? "Quitter le mode test" : "Tester"}
              // The branch and the file stay; a search value left undefined is not written.
              link={projectEditorLink(project.slug, {
                ...search,
                test: search.test ? undefined : true,
              })}
              unavailable={
                !search.test && local.kind === "off"
                  ? "Lancez Local (pnpm dev) pour tester."
                  : undefined
              }
            />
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
          test={search.test === true}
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
  test,
}: {
  project: Project;
  branch: string | undefined;
  path: string | undefined;
  test: boolean;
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
          <Link {...projectSettingsLink(project.slug, "depot")} className={buttonVariants()}>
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
  const shown = branch ?? workspace.defaultBranch;
  const has = (name: string) => workspace.branches.some((known) => known.name === name);
  if (!has(shown)) {
    // The way out stays in the test mode, as the page was.
    const keep = test ? { test: true } : {};
    return (
      <PageState
        icon={SearchX}
        heading={<PageHeading>Branche introuvable</PageHeading>}
        actions={
          has(workspace.defaultBranch) ? (
            <Link {...projectEditorLink(project.slug, keep)} className={buttonVariants()}>
              Ouvrir {workspace.defaultBranch}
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
  return (
    <EditorWorkspace
      project={project}
      repository={repository}
      branch={shown}
      path={path}
      test={test}
      onOpen={(file) => void navigate({ search: (previous) => ({ ...previous, path: file }) })}
      onBranch={(name) => void navigate({ search: (previous) => ({ ...previous, branch: name }) })}
    />
  );
}
