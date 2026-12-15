import { createFileRoute } from "@tanstack/react-router";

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
  const params = Route.useParams();
  const { projects, project, missing } = useProjectOf(params.project);
  return (
    <>
      <PageTitle parts={["Demandes de fusion", project?.name]} />
      <PageHeader
        crumbs={[
          projectCrumb(params.project, { project, missing }),
          { label: "Demandes de fusion" },
        ]}
      />
      {project ? (
        <PageBody width="narrow" className="gap-4">
          <PageHeading>Demandes de fusion</PageHeading>
          <MergeRequests key={project.id} project={project} />
        </PageBody>
      ) : (
        <MissingProject query={projects} heading="Demandes de fusion" width="narrow" />
      )}
    </>
  );
}
