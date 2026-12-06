import { createFileRoute } from "@tanstack/react-router";

import { EnvironmentForm } from "#src/components/environment-form";
import { useProjectOf } from "#src/components/environment-state";
import { MissingProject } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";

export const Route = createFileRoute("/projects/$project/environments/new/")({
  component: NewEnvironmentPage,
});

/** A new environment of a project: its name, and what it deploys of each application. */
function NewEnvironmentPage() {
  const params = Route.useParams();
  const { projects, project, missing } = useProjectOf(params.project);
  const title = "Nouvel environnement";
  return (
    <>
      <PageTitle parts={[title, project?.name]} />
      <PageHeader crumbs={[projectCrumb(params.project, { project, missing }), { label: title }]} />
      {project ? (
        <PageBody width="form" className="gap-6">
          <div className="flex flex-col gap-1">
            <PageHeading>{title}</PageHeading>
            <p className="text-sm text-muted-foreground">
              Chaque connexion est testée avant d'enregistrer.
            </p>
          </div>
          <EnvironmentForm project={project} />
        </PageBody>
      ) : (
        <MissingProject query={projects} heading={title} width="form" />
      )}
    </>
  );
}
