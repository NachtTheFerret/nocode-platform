import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { useProjectOf } from "#src/components/environment-state";
import { MissingProject } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { PROJECT_SETTINGS_TABS, ProjectSettings } from "#src/components/project-settings";

export const Route = createFileRoute("/projects/$project/settings/")({
  // The tab shown; none: the general one.
  validateSearch: z.object({
    tab: z.enum(PROJECT_SETTINGS_TABS).optional().catch(undefined),
  }),
  component: ProjectSettingsPage,
});

/**
 * The settings of a project, in tabs (P3 A of the big test): its name, its applications and its
 * deletion; the default view of the editor; its repository.
 */
function ProjectSettingsPage() {
  const { t } = useTranslation(["projects", "common"]);
  const params = Route.useParams();
  const { tab } = Route.useSearch();
  // The repository was the section #depot of a page without tabs: a link kept from then opens it.
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate({ from: Route.fullPath });
  const { projects, project, missing } = useProjectOf(params.project);
  return (
    <>
      <PageTitle parts={[t("common:nav.settings"), project?.name]} />
      <PageHeader
        crumbs={[
          projectCrumb(params.project, { project, missing }),
          { label: t("common:nav.settings") },
        ]}
      />
      {project ? (
        <PageBody width="form" className="gap-4">
          <PageHeading>{t("common:nav.projectSettings")}</PageHeading>
          {/* Another project, another form: what is typed belongs to the one it was typed for. */}
          <ProjectSettings
            key={project.id}
            project={project}
            tab={tab ?? (hash === "depot" ? "repository" : "general")}
            onTab={(next) =>
              void navigate({
                search: (previous) => ({
                  ...previous,
                  tab: next === "general" ? undefined : next,
                }),
                replace: true,
              })
            }
          />
        </PageBody>
      ) : (
        <MissingProject query={projects} heading={t("common:nav.projectSettings")} width="form" />
      )}
    </>
  );
}
