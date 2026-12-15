import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { usePlace } from "#src/components/environment-state";
import { MissingEnvironment } from "#src/components/load-state";
import { Monitoring } from "#src/components/monitoring";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import type { EnvironmentPlace } from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";

export const Route = createFileRoute("/projects/$project/environments/$environment/monitoring/")({
  component: MonitoringPage,
});

/**
 * How an environment is doing (F-monitoring): one environment at a time, the one of the sidebar,
 * as the owner asked on 12 December 2026, not the four side by side.
 */
function MonitoringPage() {
  const { t } = useTranslation(["monitoring", "common"]);
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const health = useEnvironmentHealth(place);
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: t("common:nav.monitoring") },
  );

  if (!project || !environment || !place) {
    const title = missing ? t("common:missing.environment") : t("common:nav.monitoring");
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <MissingEnvironment query={projects} heading={title} />
      </>
    );
  }
  return (
    <>
      <PageTitle parts={[t("common:nav.monitoring"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-6">
        <div className="flex flex-col gap-1">
          <PageHeading>{t("common:nav.monitoring")}</PageHeading>
          <p className="text-sm text-muted-foreground">
            {t("intro", {
              name: environment.name,
              seconds: POLL_MS.environment / 1000,
            })}
          </p>
        </div>
        {/* Another environment: nothing of the previous one stays. */}
        <Monitoring
          key={place.environmentId}
          project={project}
          environment={environment}
          place={place}
          health={health}
        />
      </PageBody>
    </>
  );
}
