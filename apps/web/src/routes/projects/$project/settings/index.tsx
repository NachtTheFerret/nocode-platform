import { createFileRoute } from "@tanstack/react-router";

import { useProjectOf } from "#src/components/environment-state";
import { MissingProject } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { ProjectSettings } from "#src/components/project-settings";

export const Route = createFileRoute("/projects/$project/settings/")({
  component: ProjectSettingsPage,
});

/** The settings of a project: its name, its applications, its repository, its deletion. */
function ProjectSettingsPage() {
  const params = Route.useParams();
  const { projects, project, missing } = useProjectOf(params.project);
  return (
    <>
      <PageTitle parts={["Réglages", project?.name]} />
      <PageHeader
        width="form"
        crumbs={[projectCrumb(params.project, { project, missing }), { label: "Réglages" }]}
      />
      <PageBody width="form" className="gap-6">
        <div className="flex flex-col gap-1">
          <PageHeading>{missing ? "Projet introuvable" : "Réglages du projet"}</PageHeading>
          {project && (
            <p className="text-sm text-muted-foreground">
              Son nom, les applications qu'il déclare, son dépôt, et sa suppression.
            </p>
          )}
        </div>
        {project ? (
          // Another project, another form: what is typed belongs to the one it was typed for.
          <ProjectSettings key={project.id} project={project} />
        ) : (
          <MissingProject query={projects} />
        )}
      </PageBody>
    </>
  );
}
