import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";

import { EnvironmentForm } from "#src/components/environment-form";
import { useProjectOf } from "#src/components/environment-state";
import { QueryState } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { buttonVariants } from "#src/components/ui/button";
import { homeLink, projectLink } from "#src/lib/links";

export const Route = createFileRoute("/projects/$project/environments/new/")({
  component: NewEnvironmentPage,
});

/** A new environment of a project: its name, and what it deploys of each application. */
function NewEnvironmentPage() {
  const params = Route.useParams();
  const { projects, project } = useProjectOf(params.project);
  const title = "Nouvel environnement";
  return (
    <>
      <PageTitle parts={[title, project?.name]} />
      <PageHeader
        width="form"
        crumbs={[
          { label: project?.name ?? "Projet", link: projectLink(params.project) },
          { label: title },
        ]}
      />
      <PageBody width="form" className="gap-6">
        <div className="flex flex-col gap-1">
          <PageHeading>{title}</PageHeading>
          <p className="text-sm text-muted-foreground">
            Chaque connexion est testée avant d'enregistrer.
          </p>
        </div>
        {project ? (
          <EnvironmentForm project={project} />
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
