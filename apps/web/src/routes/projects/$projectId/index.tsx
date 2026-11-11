import { newEnvironmentSchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, LayoutDashboard, List, Server } from "lucide-react";
import { useState } from "react";

import {
  addEnvironment,
  deleteEnvironment,
  getListProjectsQueryKey,
  useListProjects,
} from "#src/api/generated/api";
import type { Environment } from "#src/api/generated/api.schemas";
import { EnvironmentStateLine, useEnvironmentState } from "#src/components/environment-state";
import { useAppForm } from "#src/components/form";
import { LoadError, Loading } from "#src/components/load-state";
import { isProduction, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { cn } from "#src/lib/utils";

export const Route = createFileRoute("/projects/$projectId/")({
  component: ProjectPage,
});

function ProjectPage() {
  const { projectId } = Route.useParams();
  const { data, isPending, refetch } = useListProjects();
  const project = data?.projects.find((candidate) => candidate.id === projectId);
  const crumbs = [
    { label: "Projets", link: { to: "/" } as const },
    { label: project?.name ?? "Projet" },
  ];

  // The heading comes before what loads: it takes the focus after a navigation. The data is tested
  // first: a later read that fails keeps the page, and what is typed in it.
  if (!data) {
    return (
      <>
        <PageHeader crumbs={crumbs} />
        <div className="space-y-4 p-6">
          <PageHeading>Projet</PageHeading>
          {isPending ? (
            <Loading>Chargement du projet…</Loading>
          ) : (
            <LoadError onRetry={refetch}>Le projet n'a pas pu se charger.</LoadError>
          )}
        </div>
      </>
    );
  }
  if (!project) {
    return (
      <>
        <PageHeader crumbs={[crumbs[0]!, { label: "Projet introuvable" }]} />
        <div className="space-y-4 p-6">
          <PageHeading>Projet introuvable</PageHeading>
          <p>
            Ce projet n'existe pas, ou plus.{" "}
            <Link to="/" className="underline underline-offset-4">
              Revenir aux projets
            </Link>
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      <title>{project.name}</title>
      <PageHeader crumbs={crumbs} />
      <div className="grid gap-6 p-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <PageHeading>{project.name}</PageHeading>
          {project.environments.length === 0 ? (
            <p>
              Ce projet n'a pas encore d'environnement. Ajoutez celui où il tourne : son adresse, et
              la clé ADMIN_API_KEY du .env de son API.
            </p>
          ) : (
            <ul className="grid gap-3 lg:grid-cols-2">
              {project.environments.map((environment) => (
                <EnvironmentCard
                  key={environment.id}
                  projectId={projectId}
                  environment={environment}
                />
              ))}
            </ul>
          )}
        </div>
        <NewEnvironment projectId={projectId} />
      </div>
    </>
  );
}

function EnvironmentCard({
  projectId,
  environment,
}: {
  projectId: string;
  environment: Environment;
}) {
  const state = useEnvironmentState(projectId, environment.id);
  const params = { projectId, environmentId: environment.id };
  // A failed check keeps the data of the one before, which no longer holds.
  const up = !state.isError && state.data?.state === "up" ? state.data : undefined;
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Server aria-hidden className="size-4 text-muted-foreground" />
        <h2
          className={cn(
            "text-base font-semibold",
            isProduction(environment.name) && "text-status-failed",
          )}
        >
          {environment.name}
        </h2>
        <code className="truncate font-mono text-xs text-muted-foreground">{environment.url}</code>
      </div>
      <EnvironmentStateLine
        state={state.data}
        isPending={state.isPending}
        isError={state.isError}
      />
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <dt>Ajouté</dt>
        <dd>
          <Time value={environment.createdAt} />
        </dd>
        {up && (
          <>
            <dt>Workflows</dt>
            <dd>{up.workflows}</dd>
            <dt>API d'administration</dt>
            <dd>révision {up.revision}</dd>
          </>
        )}
      </dl>
      {/* Each card has the same actions: their names say which environment they act on. */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          aria-label={`Vue d'ensemble de ${environment.name}`}
          render={<Link to="/projects/$projectId/environments/$environmentId" params={params} />}
        >
          <LayoutDashboard aria-hidden /> Vue d'ensemble
        </Button>
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          aria-label={`Les runs de ${environment.name}`}
          render={
            <Link to="/projects/$projectId/environments/$environmentId/runs" params={params} />
          }
        >
          <List aria-hidden /> Runs <ArrowRight aria-hidden />
        </Button>
        <RemoveEnvironment projectId={projectId} environment={environment} />
      </div>
    </li>
  );
}

function NewEnvironment({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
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
      await navigate({
        to: "/projects/$projectId/environments/$environmentId",
        params: { projectId, environmentId: environment.id },
      });
    },
  });
  return (
    <section className="h-fit space-y-3 rounded-xl border bg-card p-4">
      <h2 className="text-base font-semibold">Ajouter un environnement</h2>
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
  const [asked, setAsked] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2 text-sm">
      {asked ? (
        <>
          <span className="text-muted-foreground">
            L'outil oublie son adresse et sa clé ; le projet n'est pas touché.
          </span>
          <Button
            variant="destructive"
            size="sm"
            onClick={async () => {
              setFailed(false);
              try {
                await deleteEnvironment(projectId, environment.id);
                await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
              } catch {
                setFailed(true);
              }
            }}
          >
            Retirer {environment.name}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Garder l'environnement ${environment.name}`}
            onClick={() => setAsked(false)}
          >
            Garder
          </Button>
        </>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Retirer l'environnement ${environment.name}…`}
          onClick={() => setAsked(true)}
        >
          Retirer…
        </Button>
      )}
      {failed && (
        <p role="alert" className="w-full text-destructive">
          L'environnement n'a pas pu être retiré : réessayez.
        </p>
      )}
    </div>
  );
}
