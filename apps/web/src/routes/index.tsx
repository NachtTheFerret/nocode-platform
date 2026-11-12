import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, List, Plus } from "lucide-react";

import { useListProjects } from "#src/api/generated/api";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { EnvironmentStateLine, stateOf } from "#src/components/environment-state";
import { QueryState, StaleNotice, TOOL_FAILED } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { HeaderAction, PageHeader, ProductionMark } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { ProjectMark } from "#src/components/place-mark";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { newProjectLink, overviewLink, placeOf, projectLink, runsLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

export const Route = createFileRoute("/")({
  component: ProjectsPage,
});

function ProjectsPage() {
  const projects = useListProjects();
  return (
    <>
      <PageTitle parts={["Projets"]} />
      <PageHeader
        crumbs={[{ label: "Projets" }]}
        actions={
          <HeaderAction
            icon={<Plus aria-hidden />}
            label="Nouveau projet"
            link={newProjectLink()}
          />
        }
      />
      <PageBody>
        <PageHeading>Projets</PageHeading>
        <StaleNotice query={projects} why={TOOL_FAILED}>
          Les projets n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
        </StaleNotice>
        {/* The height of a card while it loads. */}
        <div className={cn("min-w-0", projects.isPending && "min-h-40")}>
          <QueryState
            query={projects}
            loading="Chargement des projets…"
            error="Les projets n'ont pas pu se charger."
          >
            {(data) =>
              data.projects.length === 0 ? (
                <p className="text-muted-foreground">
                  Aucun projet pour l'instant :{" "}
                  <Link {...newProjectLink()} className="underline underline-offset-4">
                    créez le premier
                  </Link>
                  .
                </p>
              ) : (
                // Side by side when two fit, two to a row on a laptop; one alone fills the row.
                <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,28rem),1fr))] gap-3">
                  {data.projects.map((project) => (
                    <ProjectCard key={project.id} project={project} />
                  ))}
                </ul>
              )
            }
          </QueryState>
        </div>
      </PageBody>
    </>
  );
}

/**
 * A link of a line of text: 24 px tall at least with a mouse, 44 px on a touch screen. Its colour
 * changes in a moment under the pointer; pressed, at once: a tap has no hover.
 */
const lineLink =
  "inline-flex min-h-[max(1.5rem,24px)] items-center transition-colors pointer-coarse:min-h-11 pointer-coarse:min-w-11 hover:underline active:underline active:transition-none";

function ProjectCard({ project }: { project: Project }) {
  return (
    <li className="min-w-0 rounded-xl border bg-card p-4">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <ProjectMark project={project} />
        <Link {...projectLink(project.slug)} className={cn(lineLink, "min-w-0")}>
          <span className="truncate" title={project.name}>
            {project.name}
          </span>
        </Link>
      </h2>
      {project.environments.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Aucun environnement : ajoutez-en un sur la page du projet.
        </p>
      ) : (
        <ul className="@container mt-3 divide-y rounded-lg border">
          {project.environments.map((environment) => (
            <EnvironmentLine key={environment.id} project={project} environment={environment} />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * An environment of a card: its name and its runs on the first line, how it is doing between them
 * when the card is wide enough, under them otherwise, where a long state reads on whole lines. The
 * three on the baseline of their text: a box that starts with an icon would take its baseline from
 * the bottom of the icon, its text then a few pixels off the others.
 */
function EnvironmentLine({
  project,
  environment,
}: {
  project: { id: string; slug: string };
  environment: Environment;
}) {
  const ids = placeOf(project, environment);
  const health = useEnvironmentHealth(ids);
  const state = stateOf(health.data);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 px-3 py-1.5 @md:grid-cols-[auto_minmax(0,1fr)_auto]">
      <span className="col-start-1 row-start-1 inline-flex min-w-0 items-baseline gap-1.5">
        <Link {...overviewLink(ids)} className={cn(lineLink, "min-w-0 font-medium")}>
          <span className="truncate" title={environment.name}>
            {environment.name}
          </span>
        </Link>
        <ProductionMark name={environment.name} />
      </span>
      <EnvironmentStateLine
        state={state === "none" ? undefined : state}
        none={state === "none"}
        isError={health.isError}
        className="col-span-2 col-start-1 row-start-2 min-w-0 pb-1 @md:col-span-1 @md:col-start-2 @md:row-start-1 @md:pb-0"
      />
      <Link
        {...runsLink(ids)}
        aria-label={`Les runs de ${environment.name}`}
        className={cn(
          lineLink,
          // Its text on the baseline, its icons in the middle of the line, the line in the middle
          // of its target.
          "col-start-2 row-start-1 flex-wrap content-center items-baseline gap-1 text-sm text-muted-foreground hover:text-foreground active:text-foreground @md:col-start-3 [&_svg]:size-3.5 [&_svg]:self-center",
        )}
      >
        <List aria-hidden /> Runs <ArrowRight aria-hidden />
      </Link>
    </li>
  );
}
