import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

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

/** The settings of an environment: its name, what it deploys of each application. */
function EnvironmentSettingsPage() {
  const { t } = useTranslation(["environments", "common"]);
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: t("common:nav.settings") },
  );

  if (!project || !environment) {
    const title = missing ? t("common:missing.environment") : t("common:words.environment");
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <MissingEnvironment query={projects} heading={title} width="form" />
      </>
    );
  }

  return (
    <>
      <PageTitle parts={[t("common:nav.settings"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody width="form" className="gap-6">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2">
            <PageHeading>{t("form.title", { name: environment.name })}</PageHeading>
            <ProductionMark name={environment.name} />
          </div>
          <p className="text-sm text-muted-foreground">{t("form.titleHint")}</p>
        </div>
        {/* Another environment, another form: what is typed belongs to the one it was typed for. */}
        <EnvironmentForm key={environment.id} project={project} environment={environment} />
      </PageBody>
    </>
  );
}
