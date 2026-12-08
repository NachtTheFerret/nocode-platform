import { createFileRoute } from "@tanstack/react-router";

import { useProjectOf } from "#src/components/environment-state";
import { MissingProject, StaleNotice, TOOL_FAILED } from "#src/components/load-state";
import { Monitoring } from "#src/components/monitoring";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { POLL_MS } from "#src/lib/polling";

export const Route = createFileRoute("/projects/$project/monitoring/")({
  component: MonitoringPage,
});

/**
 * How each environment of a project is doing (G6 of the big test): what the console already reads
 * of them, side by side. The charts per hour and the failures per workflow come with lot 4.
 */
function MonitoringPage() {
  const params = Route.useParams();
  const { projects, project, missing } = useProjectOf(params.project);
  return (
    <>
      <PageTitle parts={["Monitoring", project?.name]} />
      <PageHeader
        crumbs={[projectCrumb(params.project, { project, missing }), { label: "Monitoring" }]}
      />
      {project ? (
        <PageBody className="gap-6">
          <div className="flex flex-col gap-1">
            <PageHeading>Monitoring</PageHeading>
            <p className="text-sm text-muted-foreground">
              Chaque environnement du projet, relu toutes les {POLL_MS.environment / 1000} secondes.
            </p>
          </div>
          <StaleNotice query={projects} why={TOOL_FAILED}>
            Le projet n'a pas pu être relu : il est montré tel qu'il était.
          </StaleNotice>
          {/* Another project, other environments: nothing of the previous one stays. */}
          <Monitoring key={project.id} project={project} />
        </PageBody>
      ) : (
        <MissingProject query={projects} heading="Monitoring" />
      )}
    </>
  );
}
