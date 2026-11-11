import { newProjectSchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, Folder, List } from "lucide-react";

import { createProject, getListProjectsQueryKey, useListProjects } from "#src/api/generated/api";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { EnvironmentStateLine, useEnvironmentState } from "#src/components/environment-state";
import { useAppForm } from "#src/components/form";
import { LoadError, Loading } from "#src/components/load-state";
import { isProduction, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { cn } from "#src/lib/utils";

export const Route = createFileRoute("/")({
  head: () => ({ meta: [{ title: "Projets" }] }),
  component: ProjectsPage,
});

function ProjectsPage() {
  const { data, isPending, refetch } = useListProjects();
  return (
    <>
      <PageHeader crumbs={[{ label: "Projets" }]} />
      <div className="grid gap-6 p-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <PageHeading>Projets</PageHeading>
          {/* The data first: a later read that fails keeps the list. */}
          {data ? (
            data.projects.length === 0 ? (
              <p className="text-muted-foreground">
                Aucun projet pour l'instant : créez le premier.
              </p>
            ) : (
              <ul className="grid gap-3 lg:grid-cols-2">
                {data.projects.map((project) => (
                  <ProjectCard key={project.id} project={project} />
                ))}
              </ul>
            )
          ) : isPending ? (
            <Loading>Chargement des projets…</Loading>
          ) : (
            <LoadError onRetry={refetch}>Les projets n'ont pas pu se charger.</LoadError>
          )}
        </div>
        <NewProject />
      </div>
    </>
  );
}

function ProjectCard({ project }: { project: Project }) {
  return (
    <li className="rounded-xl border bg-card p-4">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Folder aria-hidden className="size-4 text-muted-foreground" />
        <Link
          to="/projects/$projectId"
          params={{ projectId: project.id }}
          className="hover:underline"
        >
          {project.name}
        </Link>
      </h2>
      {project.environments.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Aucun environnement : ajoutez-en un sur la page du projet.
        </p>
      ) : (
        <ul className="mt-3 divide-y rounded-lg border">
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

function EnvironmentLine({
  projectId,
  environment,
}: {
  projectId: string;
  environment: Environment;
}) {
  const state = useEnvironmentState(projectId, environment.id);
  const params = { projectId, environmentId: environment.id };
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
      <Link
        to="/projects/$projectId/environments/$environmentId"
        params={params}
        className={cn(
          "font-medium hover:underline",
          isProduction(environment.name) && "text-status-failed",
        )}
      >
        {environment.name}
      </Link>
      <EnvironmentStateLine
        state={state.data}
        isPending={state.isPending}
        isError={state.isError}
        className="min-w-0 flex-1"
      />
      <Link
        to="/projects/$projectId/environments/$environmentId/runs"
        params={params}
        aria-label={`Les runs de ${environment.name}`}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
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
      await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      await navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    },
  });
  return (
    <section className="h-fit space-y-3 rounded-xl border bg-card p-4">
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
