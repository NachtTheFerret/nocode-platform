import { newProjectSchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, Folder, List } from "lucide-react";

import { createProject, getListProjectsQueryKey, useListProjects } from "#src/api/generated/api";
import type { Environment, Project, Projects } from "#src/api/generated/api.schemas";
import { EnvironmentStateLine, useEnvironmentState } from "#src/components/environment-state";
import { useAppForm } from "#src/components/form";
import { QueryState, StaleNotice, TOOL_FAILED } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, ProductionMark } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { overviewLink, projectLink, runsLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

export const Route = createFileRoute("/")({
  component: ProjectsPage,
});

function ProjectsPage() {
  const projects = useListProjects();
  return (
    <>
      <PageTitle parts={["Projets"]} />
      <PageHeader crumbs={[{ label: "Projets" }]} />
      <PageBody>
        <PageHeading>Projets</PageHeading>
        <StaleNotice query={projects} why={TOOL_FAILED}>
          Les projets n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
        </StaleNotice>
        {/* The list and the form start at the same height, side by side when the page is wide
            enough for both, the form under the list otherwise. */}
        <div className="grid grid-cols-1 items-start gap-6 @5xl/page:grid-cols-[minmax(0,1fr)_20rem]">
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
                    Aucun projet pour l'instant : créez le premier.
                  </p>
                ) : (
                  // Side by side when two fit; one alone fills the row.
                  <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] gap-3">
                    {data.projects.map((project) => (
                      <ProjectCard key={project.id} project={project} />
                    ))}
                  </ul>
                )
              }
            </QueryState>
          </div>
          {/* With the list, or its failure: drawn before, under the list, it would go down as the
              list came in. */}
          {!projects.isPending && <NewProject />}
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
        <Folder aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <Link {...projectLink(project.id)} className={cn(lineLink, "min-w-0")}>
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
            <EnvironmentLine
              key={environment.id}
              projectId={project.id}
              environment={environment}
            />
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
  projectId,
  environment,
}: {
  projectId: string;
  environment: Environment;
}) {
  const state = useEnvironmentState(projectId, environment.id);
  const ids = { projectId, environmentId: environment.id };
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
        state={state.data}
        isError={state.isError}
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

function NewProject() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const form = useAppForm({
    defaultValues: { name: "" },
    validators: { onSubmit: newProjectSchema },
    onSubmit: async ({ value }) => {
      const project = await createProject(newProjectSchema.parse(value));
      // Its page reads it from the list: in it at once, from the answer, even when reading the
      // list again fails (the page would say it does not exist), and without waiting for it.
      queryClient.setQueryData<Projects>(
        getListProjectsQueryKey(),
        (list) => list && { projects: [...list.projects, project] },
      );
      void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      await navigate(projectLink(project.id));
    },
  });
  return (
    // A name is short: under the list, the form keeps the width of one.
    <section className="w-full max-w-md space-y-3 rounded-xl border bg-card p-4 @5xl/page:max-w-none">
      <h2 className="text-base font-semibold">Nouveau projet</h2>
      <form.AppForm>
        <form.Form>
          <form.AppField name="name">
            {(field) => <field.TextField label="Nom" autoComplete="off" />}
          </form.AppField>
          <form.SubmitButton>Créer le projet</form.SubmitButton>
        </form.Form>
      </form.AppForm>
    </section>
  );
}
