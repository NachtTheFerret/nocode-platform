import { createFileRoute, Link } from "@tanstack/react-router";
import { Plus, Settings2 } from "lucide-react";

import { useProjectOf } from "#src/components/environment-state";
import { MissingProject, StaleNotice, TOOL_FAILED } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { HeaderAction, PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { ProjectMark } from "#src/components/place-mark";
import { ProjectMatrix } from "#src/components/project-matrix";
import { InlineCode } from "#src/components/ui/inline-code";
import { sentenceLink } from "#src/components/ui/text-link";
import { countOf } from "#src/lib/format";
import { homeLink, newEnvironmentLink, projectSettingsLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

export const Route = createFileRoute("/projects/$project/")({
  component: ProjectPage,
});

function ProjectPage() {
  const params = Route.useParams();
  const { projects, project, missing } = useProjectOf(params.project);
  const crumbs = [
    { label: "Projets", link: homeLink() },
    projectCrumb(params.project, { project, missing }),
  ];

  // The heading comes before what loads: it takes the focus after a navigation. The data is tested
  // first: a later read that fails keeps the page, and what is typed in it.
  if (!project) {
    const title = missing ? "Projet introuvable" : "Projet";
    return (
      <>
        <PageTitle parts={[title]} />
        <PageHeader crumbs={crumbs} />
        {/* The column of the loaded page: its heading, which has the focus, stays where it is. */}
        <PageBody>
          <PageHeading>{title}</PageHeading>
          {/* The height of a card while it loads: what comes does not push the page. */}
          <div className={cn(projects.isPending && "min-h-40")}>
            <MissingProject query={projects} />
          </div>
        </PageBody>
      </>
    );
  }

  return (
    <>
      <PageTitle parts={[project.name]} />
      <PageHeader
        crumbs={crumbs}
        actions={
          <>
            <HeaderAction
              icon={<Plus aria-hidden />}
              label="Nouvel environnement"
              link={newEnvironmentLink(project.slug)}
            />
            <HeaderAction
              icon={<Settings2 aria-hidden />}
              label="Réglages du projet"
              link={projectSettingsLink(project.slug)}
            />
          </>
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
            {countOf(project.applications.length, "application")} ·{" "}
            {countOf(project.environments.length, "environnement")}
            {project.environments.length > 0 ? " · une base de données par environnement" : ""}
          </p>
        </div>
        <StaleNotice query={projects} why={TOOL_FAILED}>
          Le projet n'a pas pu être relu : il est montré tel qu'il était.
        </StaleNotice>
        {project.environments.length === 0 && (
          <p>
            Ce projet n'a pas encore d'environnement.{" "}
            <Link {...newEnvironmentLink(project.slug)} className={sentenceLink}>
              Ajoutez celui où il tourne
            </Link>{" "}
            : l'adresse de chaque application, et la clé <InlineCode>ADMIN_API_KEY</InlineCode> de
            chaque API.
          </p>
        )}
        <ProjectMatrix project={project} />
      </PageBody>
    </>
  );
}
