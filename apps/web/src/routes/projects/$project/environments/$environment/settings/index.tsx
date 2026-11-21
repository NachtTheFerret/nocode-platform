import { createFileRoute } from "@tanstack/react-router";

import { EnvironmentForm } from "#src/components/environment-form";
import { usePlace } from "#src/components/environment-state";
import { MissingEnvironment } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, PageHeader, ProductionMark } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import type { EnvironmentPlace } from "#src/lib/links";

export const Route = createFileRoute("/projects/$project/environments/$environment/settings/")({
  component: EnvironmentSettingsPage,
});

/** The settings of an environment: its name, what it deploys of each application, its deletion. */
function EnvironmentSettingsPage() {
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: "Réglages" },
  );

  if (!project || !environment) {
    const title = missing ? "Environnement introuvable" : "Environnement";
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader width="form" crumbs={crumbs} />
        <PageBody width="form">
          <PageHeading>{title}</PageHeading>
          <MissingEnvironment query={projects} />
        </PageBody>
      </>
    );
  }

  return (
    <>
      <PageTitle parts={["Réglages", environment.name, project.name]} />
      <PageHeader width="form" crumbs={crumbs} environment={environment} />
      <PageBody width="form" className="gap-6">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2">
            <PageHeading>Modifier l'environnement {environment.name}</PageHeading>
            <ProductionMark name={environment.name} />
          </div>
          <p className="text-sm text-muted-foreground">
            Chaque connexion est testée avant d'enregistrer.
          </p>
        </div>
        {/* Another environment, another form: what is typed belongs to the one it was typed for. */}
        <EnvironmentForm key={environment.id} project={project} environment={environment} />
      </PageBody>
    </>
  );
}
