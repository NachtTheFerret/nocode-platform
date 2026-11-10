import { newEnvironmentSchema, RUN_STATUSES, runStatusSchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import {
  addEnvironment,
  deleteEnvironment,
  getListProjectsQueryKey,
  useListEnvironmentRuns,
  useListEnvironmentWorkflows,
  useListProjects,
} from "#src/api/generated/api";
import type { Environment } from "#src/api/generated/api.schemas";
import { useAppForm } from "#src/components/form";
import { LoadError, Loading } from "#src/components/load-state";
import { Badge } from "#src/components/ui/badge";
import { Button } from "#src/components/ui/button";
import {
  ago,
  duration,
  failureOf,
  RUN_STATUS,
  retryUnlessEnvironment,
  runStatus,
} from "#src/lib/runs";

const search = z.object({
  /** The environment shown: the first by default. */
  env: z.uuid().optional(),
  workflow: z.string().optional(),
  status: runStatusSchema.optional(),
  /** The last run of the previous page. */
  after: z.uuid().optional(),
});
type Search = z.infer<typeof search>;

/**
 * The statuses a project filters on today. `paused` comes with the actions on runs (conception,
 * phase 3, step 3): a project before them answers 400 to `status=paused`.
 */
const FILTERED_STATUSES = RUN_STATUSES.filter((status) => status !== "paused");

export const Route = createFileRoute("/projects/$projectId/")({
  validateSearch: search,
  component: ProjectPage,
});

function ProjectPage() {
  const { projectId } = Route.useParams();
  const query = Route.useSearch();
  const { data, isPending, refetch } = useListProjects();

  // The heading comes before what loads: it takes the focus after a navigation. The data is tested
  // first: a later read that fails keeps the page, and what is typed in it.
  if (!data) {
    return (
      <>
        <h1 tabIndex={-1} className="text-2xl font-medium outline-none">
          Projet
        </h1>
        {isPending ? (
          <Loading>Chargement du projet…</Loading>
        ) : (
          <LoadError onRetry={refetch}>Le projet n'a pas pu se charger.</LoadError>
        )}
      </>
    );
  }
  const project = data.projects.find((candidate) => candidate.id === projectId);
  if (!project) {
    return (
      <>
        <h1 tabIndex={-1} className="text-2xl font-medium outline-none">
          Projet introuvable
        </h1>
        <p>
          Ce projet n'existe pas, ou plus.{" "}
          <Link to="/" className="underline underline-offset-4">
            Revenir aux projets
          </Link>
        </p>
      </>
    );
  }
  const environment =
    project.environments.find((candidate) => candidate.id === query.env) ?? project.environments[0];

  return (
    <>
      <title>{project.name}</title>
      <p className="text-sm">
        <Link to="/" className="text-muted-foreground underline-offset-4 hover:underline">
          ← Projets
        </Link>
      </p>
      <h1 tabIndex={-1} className="text-2xl font-medium outline-none">
        {project.name}
      </h1>
      {environment ? (
        <>
          <nav aria-label="Environnements" className="flex flex-wrap gap-4 border-b text-sm">
            {project.environments.map((candidate) => (
              <Link
                key={candidate.id}
                to="/projects/$projectId"
                params={{ projectId }}
                search={{ env: candidate.id }}
                aria-current={candidate.id === environment.id ? "page" : undefined}
                className="-mb-px border-b-2 border-transparent pb-2 aria-[current=page]:border-foreground aria-[current=page]:font-medium"
              >
                {candidate.name}
              </Link>
            ))}
          </nav>
          <Runs
            // A new environment starts from its first page and no filter.
            key={environment.id}
            projectId={projectId}
            environment={environment}
            query={query}
          />
        </>
      ) : (
        <p>
          Ce projet n'a pas encore d'environnement. Ajoutez celui où il tourne : son adresse, et la
          clé ADMIN_API_KEY du .env de son API.
        </p>
      )}
      <NewEnvironment projectId={projectId} />
      {environment && <RemoveEnvironment projectId={projectId} environment={environment} />}
    </>
  );
}

function Runs({
  projectId,
  environment,
  query,
}: {
  projectId: string;
  environment: Environment;
  query: Search;
}) {
  const navigate = useNavigate({ from: "/projects/$projectId/" });
  const options = { query: { retry: retryUnlessEnvironment } };
  const workflows = useListEnvironmentWorkflows(projectId, environment.id, options);
  const runs = useListEnvironmentRuns(
    projectId,
    environment.id,
    { workflow: query.workflow, status: query.status, after: query.after },
    options,
  );
  const filter = (change: Partial<Search>) =>
    navigate({ search: (previous) => ({ ...previous, ...change, after: undefined }) });

  return (
    <section className="space-y-3" aria-labelledby="runs">
      <h2 id="runs" className="font-medium">
        Runs de {environment.name}
      </h2>
      <div className="flex flex-wrap gap-3 text-sm">
        <label className="flex items-center gap-2">
          Workflow
          <select
            className="rounded-md border bg-background px-2 py-1"
            value={query.workflow ?? ""}
            onChange={(event) => filter({ workflow: event.target.value || undefined })}
          >
            <option value="">Tous</option>
            {workflows.data?.workflows.map((workflow) => (
              <option key={workflow.slug} value={workflow.slug}>
                {workflow.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          Statut
          <select
            className="rounded-md border bg-background px-2 py-1"
            value={query.status ?? ""}
            onChange={(event) =>
              filter({ status: runStatusSchema.safeParse(event.target.value).data })
            }
          >
            <option value="">Tous</option>
            {FILTERED_STATUSES.map((status) => (
              <option key={status} value={status}>
                {RUN_STATUS[status].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {runs.isPending ? (
        <Loading>Chargement des runs…</Loading>
      ) : runs.isError ? (
        <LoadError onRetry={runs.refetch}>{failureOf(runs.error)}</LoadError>
      ) : runs.data.runs.length === 0 ? (
        <p className="text-muted-foreground">
          {query.workflow || query.status
            ? "Aucun run avec ces filtres."
            : "Aucun run pour l'instant."}
        </p>
      ) : (
        <>
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground">
              <tr className="border-b">
                <th className="py-2 font-normal">Workflow</th>
                <th className="py-2 font-normal">Version</th>
                <th className="py-2 font-normal">Statut</th>
                <th className="py-2 font-normal">Démarré</th>
                <th className="py-2 font-normal">Durée</th>
              </tr>
            </thead>
            <tbody>
              {runs.data.runs.map((run) => {
                const status = runStatus(run.status);
                return (
                  <tr key={run.id} className="border-b">
                    <td className="py-2">
                      <Link
                        to="/projects/$projectId/environments/$environmentId/runs/$runId"
                        params={{ projectId, environmentId: environment.id, runId: run.id }}
                        className="underline-offset-4 hover:underline"
                      >
                        {run.workflow}
                      </Link>
                    </td>
                    <td className="py-2">{run.version}</td>
                    <td className="py-2">
                      <Badge tone={status.tone}>{status.label}</Badge>
                    </td>
                    <td className="py-2">{ago(run.createdAt)}</td>
                    <td className="py-2">{duration(run.createdAt, run.finishedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex gap-4 text-sm">
            {query.after && (
              <Link
                to="/projects/$projectId"
                params={{ projectId }}
                search={{ ...query, after: undefined }}
                className="underline underline-offset-4"
              >
                Les plus récents
              </Link>
            )}
            {runs.data.next && (
              <Link
                to="/projects/$projectId"
                params={{ projectId }}
                search={{ ...query, env: environment.id, after: runs.data.next }}
                className="underline underline-offset-4"
              >
                Runs plus anciens
              </Link>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function NewEnvironment({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate({ from: "/projects/$projectId/" });
  const form = useAppForm({
    defaultValues: { name: "", url: "", key: "" },
    validators: { onSubmit: newEnvironmentSchema },
    onSubmit: async ({ value, formApi }) => {
      // The form checks the values, the schema gives them as sent: trimmed, the address cleaned.
      const sent = newEnvironmentSchema.parse(value);
      const environment = await addEnvironment(projectId, sent).catch((error: unknown) => {
        if ((error as { status?: number }).status === 409) {
          throw Object.assign(new Error("Ce projet a déjà un environnement de ce nom."), {
            status: 409,
          });
        }
        throw error;
      });
      await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      formApi.reset();
      await navigate({ search: { env: environment.id } });
    },
  });
  return (
    <section className="space-y-3">
      <h2 className="font-medium">Ajouter un environnement</h2>
      <form.AppForm>
        <form.Form>
          <form.AppField name="name">
            {(field) => (
              <field.TextField label="Nom" description="Local, Production…" autoComplete="off" />
            )}
          </form.AppField>
          <form.AppField name="url">
            {(field) => (
              <field.TextField
                label="Adresse de l'API"
                description="Celle d'une des API du projet, comme http://localhost:3000"
                inputMode="url"
                autoComplete="off"
              />
            )}
          </form.AppField>
          <form.AppField name="key">
            {(field) => (
              <field.TextField
                label="Clé d'administration"
                description="ADMIN_API_KEY, dans le .env de cette API. L'outil la garde chiffrée."
                type="password"
                autoComplete="off"
              />
            )}
          </form.AppField>
          <form.SubmitButton>Ajouter</form.SubmitButton>
        </form.Form>
      </form.AppForm>
    </section>
  );
}

/** Two clicks: the first asks, the second removes. */
function RemoveEnvironment({
  projectId,
  environment,
}: {
  projectId: string;
  environment: Environment;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate({ from: "/projects/$projectId/" });
  const [asked, setAsked] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <section className="space-y-2 text-sm">
      {asked ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>
            L'outil oublie l'adresse et la clé de {environment.name}. Le projet n'est pas touché.
          </span>
          <Button
            variant="destructive"
            size="sm"
            onClick={async () => {
              setFailed(false);
              try {
                await deleteEnvironment(projectId, environment.id);
                await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
                await navigate({ search: {} });
              } catch {
                setFailed(true);
              }
            }}
          >
            Retirer {environment.name}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setAsked(false)}>
            Garder
          </Button>
        </div>
      ) : (
        <Button variant="outline" size="sm" onClick={() => setAsked(true)}>
          Retirer l'environnement {environment.name}
        </Button>
      )}
      {failed && (
        <p role="alert" className="text-destructive">
          L'environnement n'a pas pu être retiré : réessayez.
        </p>
      )}
    </section>
  );
}
