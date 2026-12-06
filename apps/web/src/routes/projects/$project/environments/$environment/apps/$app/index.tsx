import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { SearchX, Settings } from "lucide-react";
import { z } from "zod";

import { APPLICATION_TABS, ApplicationView } from "#src/components/application-view";
import { usePlace } from "#src/components/environment-state";
import { BackLink, Loading, PageLoadError, PageState } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, HeaderAction, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { environmentSettingsLink, type EnvironmentPlace, homeLink } from "#src/lib/links";

// In `$app/index.tsx`: a route file whose name starts with `$` reloads the page of a browser test.
export const Route = createFileRoute("/projects/$project/environments/$environment/apps/$app/")({
  // The part of an API shown; none: its overview.
  validateSearch: z.object({
    tab: z.enum(APPLICATION_TABS).optional().catch(undefined),
  }),
  component: ApplicationPage,
});

/** An application of the project in an environment. */
function ApplicationPage() {
  const params = Route.useParams();
  const { tab } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const application = project?.applications.find((candidate) => candidate.slug === params.app);
  const ids: EnvironmentPlace = place ?? {
    project: params.project,
    environment: params.environment,
    projectId: "",
    environmentId: "",
  };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: application?.name ?? "Application" },
  );

  if (!project || !environment || !place || !application) {
    const title =
      projects.data && (!environment || !application) ? "Application introuvable" : "Application";
    return (
      <>
        <PageTitle parts={[title, environment?.name, project?.name]} />
        <PageHeader crumbs={crumbs} />
        {projects.data !== undefined ? (
          <PageState
            icon={SearchX}
            heading={<PageHeading>{title}</PageHeading>}
            actions={<BackLink {...homeLink()}>Revenir aux projets</BackLink>}
          >
            <p>Ce projet n'a pas cette application, ou plus.</p>
          </PageState>
        ) : projects.isPending ? (
          <PageBody>
            <PageHeading>{title}</PageHeading>
            <Loading />
          </PageBody>
        ) : (
          <PageLoadError heading={<PageHeading>{title}</PageHeading>} onRetry={projects.refetch}>
            L'application n'a pas pu se charger.
          </PageLoadError>
        )}
      </>
    );
  }

  return (
    <>
      <PageTitle parts={[application.name, environment.name, project.name]} />
      <PageHeader
        crumbs={crumbs}
        environment={environment}
        actions={
          <HeaderAction
            icon={<Settings aria-hidden />}
            label="Réglages"
            link={environmentSettingsLink(place)}
          />
        }
      />
      <PageBody className="gap-6">
        <ApplicationView
          project={project}
          environment={environment}
          application={application}
          place={place}
          tab={tab}
          onTab={(next) =>
            void navigate({
              search: (previous) => ({ ...previous, tab: next === "overview" ? undefined : next }),
              replace: true,
            })
          }
        />
      </PageBody>
    </>
  );
}
