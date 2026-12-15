import { createFileRoute } from "@tanstack/react-router";
import { Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useProjectOf } from "#src/components/environment-state";
import { MissingProject, StaleNotice, toolFailed } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { HeaderAction, PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { ProjectMark } from "#src/components/place-mark";
import { ProjectMatrix } from "#src/components/project-matrix";
import { homeLink, projectSettingsLink } from "#src/lib/links";

export const Route = createFileRoute("/projects/$project/")({
  component: ProjectPage,
});

function ProjectPage() {
  const { t } = useTranslation(["projects", "common"]);
  const params = Route.useParams();
  const { projects, project, missing } = useProjectOf(params.project);
  const crumbs = [
    { label: t("common:nav.projects"), link: homeLink() },
    projectCrumb(params.project, { project, missing }),
  ];

  // The heading comes before what loads: it takes the focus after a navigation. The data is tested
  // first: a later read that fails keeps the page, and what is typed in it.
  if (!project) {
    const title = missing ? t("common:missing.project") : t("common:words.project");
    return (
      <>
        <PageTitle parts={[title]} />
        <PageHeader crumbs={crumbs} />
        <MissingProject query={projects} heading={title} />
      </>
    );
  }

  return (
    <>
      <PageTitle parts={[project.name]} />
      <PageHeader
        crumbs={crumbs}
        actions={
          <HeaderAction
            icon={<Settings2 aria-hidden />}
            label={t("common:nav.projectSettings")}
            link={projectSettingsLink(project.slug)}
          />
        }
      />
      <PageBody className="gap-6">
        <div className="flex flex-col gap-1">
          {/* The mark inside the heading: the heading starts at the left of the column. */}
          <PageHeading>
            <span className="inline-flex items-center gap-2">
              <ProjectMark project={project} className="size-7 text-sm [&_svg]:size-4!" />
              {project.name}
            </span>
          </PageHeading>
          <p className="text-sm text-muted-foreground">
            {t("common:counts.application", { count: project.applications.length })} ·{" "}
            {t("common:counts.environment", { count: project.environments.length })}
            {project.environments.length > 0 ? t("page.databases") : ""}
          </p>
        </div>
        <StaleNotice query={projects} why={toolFailed()}>
          {t("common:stale.project")}
        </StaleNotice>
        <ProjectMatrix project={project} />
      </PageBody>
    </>
  );
}
