import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { z } from "zod";

import { usePlace } from "#src/components/environment-state";
import { QueryState } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { type WorkflowsSearch, WorkflowsList } from "#src/components/workflows-list";
import { type EnvironmentPlace, homeLink } from "#src/lib/links";

const search = z.object({
  /** Which workflows: all, those that failed lately, those late, those disabled. */
  show: z.enum(["failing", "late", "disabled"]).optional().catch(undefined),
  /** One application, by its identifier. */
  app: z.string().optional().catch(undefined),
  /** Words a slug or a name holds. */
  q: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/projects/$project/environments/$environment/workflows/")({
  validateSearch: search,
  component: WorkflowsPage,
});

/** The workflows of an environment, grouped by the application whose description claims them. */
function WorkflowsPage() {
  const params = Route.useParams();
  const query = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: "Workflows" },
  );

  if (!project || !environment || !place) {
    const title = missing ? "Environnement introuvable" : "Workflows";
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <PageBody>
          <PageHeading>{title}</PageHeading>
          <QueryState
            query={projects}
            loading="Chargement…"
            error="Les workflows n'ont pas pu se charger."
          >
            {() => (
              <p>
                Cet environnement n'existe pas, ou plus.{" "}
                <Link {...homeLink()} className="underline underline-offset-4">
                  Revenir aux projets
                </Link>
              </p>
            )}
          </QueryState>
        </PageBody>
      </>
    );
  }

  return (
    <>
      <PageTitle parts={["Workflows", environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment.name} />
      <PageBody className="gap-4">
        <PageHeading>Workflows</PageHeading>
        <WorkflowsList
          project={project}
          environmentName={environment.name}
          place={place}
          search={query}
          onSearch={(change) =>
            void navigate({
              search: (previous: WorkflowsSearch) => ({ ...previous, ...change }),
              replace: true,
            })
          }
        />
      </PageBody>
    </>
  );
}
