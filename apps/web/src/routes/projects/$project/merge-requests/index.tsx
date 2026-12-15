import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { useProjectOf } from "#src/components/environment-state";
import { MissingProject } from "#src/components/load-state";
import { MergeRequests } from "#src/components/merge-requests";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";

export const Route = createFileRoute("/projects/$project/merge-requests/")({
  component: MergeRequestsPage,
});

/** The merge requests of a project (ADR 0029): the open ones first, then the others. */
function MergeRequestsPage() {
  const { t } = useTranslation("common");
  const params = Route.useParams();
  const { projects, project, missing } = useProjectOf(params.project);
  return (
    <>
      <PageTitle parts={[t("nav.mergeRequests"), project?.name]} />
      <PageHeader
        crumbs={[
          projectCrumb(params.project, { project, missing }),
          { label: t("nav.mergeRequests") },
        ]}
      />
      {project ? (
        <PageBody width="narrow" className="gap-4">
          <PageHeading>{t("nav.mergeRequests")}</PageHeading>
          <MergeRequests key={project.id} project={project} />
        </PageBody>
      ) : (
        <MissingProject query={projects} heading={t("nav.mergeRequests")} width="narrow" />
      )}
    </>
  );
}
