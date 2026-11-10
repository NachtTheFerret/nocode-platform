import { newProjectSchema, type RunStatus } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";

import {
  createProject,
  getListProjectsQueryKey,
  useCheckEnvironment,
  useListProjects,
} from "#src/api/generated/api";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { useAppForm } from "#src/components/form";
import { LoadError, Loading } from "#src/components/load-state";
import { Badge } from "#src/components/ui/badge";
import { PROBLEM, type Tone } from "#src/lib/runs";

export const Route = createFileRoute("/")({
  head: () => ({ meta: [{ title: "Projets" }] }),
  component: ProjectsPage,
});

/** How often the home page asks each environment how it is doing. */
const STATE_INTERVAL_MS = 10_000;

function ProjectsPage() {
  const { data, isPending, isError, refetch } = useListProjects();
  return (
    <>
      <h1 tabIndex={-1} className="text-2xl font-medium outline-none">
        Projets
      </h1>
      {isPending ? (
        <Loading>Chargement des projets…</Loading>
      ) : isError ? (
        <LoadError onRetry={refetch}>Les projets n'ont pas pu se charger.</LoadError>
      ) : data.projects.length === 0 ? (
        <p>Aucun projet pour l'instant : créez le premier.</p>
      ) : (
        <ul className="space-y-3">
          {data.projects.map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
        </ul>
      )}
      <NewProject />
    </>
  );
}

function ProjectCard({ project }: { project: Project }) {
  return (
    <li className="rounded-lg border p-4">
      <h2 className="font-medium">
        <Link
          to="/projects/$projectId"
          params={{ projectId: project.id }}
          className="underline-offset-4 hover:underline"
        >
          {project.name}
        </Link>
      </h2>
      {project.environments.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">
          Aucun environnement : ajoutez-en un sur la page du projet.
        </p>
      ) : (
        <ul className="mt-2 space-y-1.5">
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

/** The runs that still need someone to look at them, first. */
const COUNTED: { status: RunStatus; label: (n: number) => string; tone: Tone }[] = [
  { status: "running", label: (n) => `${n} en cours`, tone: "info" },
  { status: "failed", label: (n) => `${n} ${n > 1 ? "échoués" : "échoué"}`, tone: "danger" },
  { status: "waiting", label: (n) => `${n} en attente d'un événement`, tone: "warning" },
  { status: "paused", label: (n) => `${n} en pause`, tone: "warning" },
];

function EnvironmentLine({
  projectId,
  environment,
}: {
  projectId: string;
  environment: Environment;
}) {
  const { data, isPending, isError } = useCheckEnvironment(projectId, environment.id, {
    query: { refetchInterval: STATE_INTERVAL_MS },
  });
  let state;
  if (isPending) {
    state = <span className="text-muted-foreground">Vérification…</span>;
  } else if (isError) {
    state = <Badge tone="danger">L'outil n'a pas pu vérifier cet environnement</Badge>;
  } else if (data.state === "up") {
    const counts = COUNTED.filter(({ status }) => (data.runs[status] ?? 0) > 0);
    state =
      counts.length === 0 ? (
        <span className="text-muted-foreground">Rien en cours, rien en échec</span>
      ) : (
        counts.map(({ status, label, tone }) => (
          <Badge key={status} tone={tone}>
            {label(data.runs[status] ?? 0)}
          </Badge>
        ))
      );
  } else {
    state = <Badge tone="danger">{PROBLEM[data.state]}</Badge>;
  }
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      <Link
        to="/projects/$projectId"
        params={{ projectId }}
        search={{ env: environment.id }}
        className="font-medium underline-offset-4 hover:underline"
      >
        {environment.name}
      </Link>
      {state}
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
    <section className="space-y-3">
      <h2 className="font-medium">Nouveau projet</h2>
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
