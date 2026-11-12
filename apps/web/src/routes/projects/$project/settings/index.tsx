import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";

import { useProjectOf } from "#src/components/environment-state";
import { QueryState } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { ProjectSettings } from "#src/components/project-settings";
import { buttonVariants } from "#src/components/ui/button";
import { homeLink, projectLink } from "#src/lib/links";

export const Route = createFileRoute("/projects/$project/settings/")({
  component: ProjectSettingsPage,
});

/** The settings of a project: its name, its applications, its deletion. */
function ProjectSettingsPage() {
  const params = Route.useParams();
  const { projects, project } = useProjectOf(params.project);
  const missing = projects.data !== undefined && !project;
  return (
    <>
      <PageTitle parts={["Réglages", project?.name]} />
      <PageHeader
        width="form"
        crumbs={[
          {
            label: project?.name ?? (missing ? "Projet introuvable" : "Projet"),
            link: projectLink(params.project),
          },
          { label: "Réglages" },
        ]}
      />
      <PageBody width="form" className="gap-6">
        <div className="flex flex-col gap-1">
          <PageHeading>
            {project
              ? `Réglages de ${project.name}`
              : missing
                ? "Projet introuvable"
                : "Réglages du projet"}
          </PageHeading>
          {project && (
            <p className="text-sm text-muted-foreground">
              Son nom, les applications qu'il déclare, et sa suppression.
            </p>
          )}
        </div>
        {project ? (
          // Another project, another form: what is typed belongs to the one it was typed for.
          <ProjectSettings key={project.id} project={project} />
        ) : (
          <QueryState
            query={projects}
            loading="Chargement du projet…"
            error="Le projet n'a pas pu se charger."
          >
            {() => (
              <div className="flex flex-col items-start gap-3">
                <p>Ce projet n'existe pas, ou plus.</p>
                <Link
                  {...homeLink()}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <ArrowLeft aria-hidden /> Revenir aux projets
                </Link>
              </div>
            )}
          </QueryState>
        )}
      </PageBody>
    </>
  );
}
