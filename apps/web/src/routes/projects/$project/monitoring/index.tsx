import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { useProjectOf } from "#src/components/environment-state";
import { Loading, MissingProject } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, projectCrumb } from "#src/components/page-header";
import { defaultEnvironmentOf } from "#src/lib/environment";
import { monitoringLink, placeOf } from "#src/lib/links";
import { usePreference } from "#src/lib/preferences";

export const Route = createFileRoute("/projects/$project/monitoring/")({
  component: MonitoringOfTheSidebar,
});

/**
 * The address the Monitoring of a project had while it showed every environment: it leads to the
 * Monitoring of the environment of the sidebar, which the page now shows alone.
 */
function MonitoringOfTheSidebar() {
  const { t } = useTranslation(["monitoring", "common"]);
  const params = Route.useParams();
  const { projects, project, missing } = useProjectOf(params.project);
  // The environment of the sidebar: the one visited last in this project, else its Dev.
  const last = usePreference((preferences) => preferences.lastPlace);
  if (project) {
    const environment =
      (last?.project === project.slug
        ? project.environments.find((candidate) => candidate.slug === last.environment)
        : undefined) ?? defaultEnvironmentOf(project);
    if (environment) {
      return <Navigate {...monitoringLink(placeOf(project, environment))} replace />;
    }
  }
  return (
    <>
      <PageTitle parts={[t("common:nav.monitoring"), project?.name]} />
      <PageHeader
        crumbs={[
          projectCrumb(params.project, { project, missing }),
          { label: t("common:nav.monitoring") },
        ]}
      />
      {project ? (
        <PageBody>
          <Loading>{t("opening")}</Loading>
        </PageBody>
      ) : (
        <MissingProject query={projects} heading={t("common:nav.monitoring")} />
      )}
    </>
  );
}
