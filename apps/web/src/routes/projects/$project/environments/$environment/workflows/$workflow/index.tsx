import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ListTree } from "lucide-react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { usePlace } from "#src/components/environment-state";
import { MissingEnvironment } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, HeaderAction, PageHeader } from "#src/components/page-header";
import { WORKFLOW_TABS, WorkflowView } from "#src/components/workflow-view";
import { type EnvironmentPlace, runsLink, workflowsLink } from "#src/lib/links";

// In `$workflow/index.tsx`: a route file whose name starts with `$` reloads the page of a browser
// test.
export const Route = createFileRoute(
  "/projects/$project/environments/$environment/workflows/$workflow/",
)({
  // The part shown; none: its overview.
  validateSearch: z.object({
    tab: z.enum(WORKFLOW_TABS).optional().catch(undefined),
  }),
  component: WorkflowPage,
});

/** A workflow of an environment, by its slug. */
function WorkflowPage() {
  const { t } = useTranslation(["workflow", "common"]);
  const params = Route.useParams();
  const { tab } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? {
    project: params.project,
    environment: params.environment,
    projectId: "",
    environmentId: "",
  };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: t("common:nav.workflows"), link: workflowsLink(ids) },
    { label: params.workflow },
  );

  if (!project || !environment || !place) {
    const title = missing ? t("common:missing.environment") : t("common:words.workflow");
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
      <PageTitle parts={[params.workflow, environment.name, project.name]} />
      <PageHeader
        crumbs={crumbs}
        environment={environment}
        actions={
          <HeaderAction
            icon={<ListTree aria-hidden />}
            label={t("common:nav.runs")}
            link={runsLink(place, { workflow: params.workflow })}
          />
        }
      />
      <PageBody className="gap-6">
        <WorkflowView
          project={project}
          environment={environment}
          slug={params.workflow}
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
