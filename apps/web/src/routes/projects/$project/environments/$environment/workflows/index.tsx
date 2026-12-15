import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { usePlace } from "#src/components/environment-state";
import { MissingEnvironment } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, PageHeader } from "#src/components/page-header";
import { WorkflowsList } from "#src/components/workflows-list";
import type { EnvironmentPlace } from "#src/lib/links";
import type { WorkflowsSearch } from "#src/lib/workflow-query";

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
  const { t } = useTranslation(["workflows", "common"]);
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
    { label: t("common:nav.workflows") },
  );

  if (!project || !environment || !place) {
    const title = missing ? t("common:missing.environment") : t("common:nav.workflows");
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <MissingEnvironment query={projects} heading={title} error={t("loadFailed")} />
      </>
    );
  }

  return (
    <>
      <PageTitle parts={[t("common:nav.workflows"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <WorkflowsList
          project={project}
          environment={environment}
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
