import { createFileRoute, Link } from "@tanstack/react-router";
import { Server } from "lucide-react";

import { useReadEnvironmentEngine } from "#src/api/generated/api";
import { usePlace } from "#src/components/environment-state";
import { LoadError, Loading, QueryState } from "#src/components/load-state";
import { Engine } from "#src/components/overview/engine";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { lookOf, StateDisc, useEnvironmentHealth } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { formatMs } from "#src/lib/format";
import { applicationLink, type EnvironmentPlace, homeLink } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { cn } from "#src/lib/utils";

export const Route = createFileRoute("/projects/$project/environments/$environment/database/")({
  component: DatabasePage,
});

/**
 * The database of an environment, which its APIs share: the engine that runs there (its outbox, its
 * late wake-ups, its leases, its workers), its clock beside the tool's, and the APIs that use it.
 */
function DatabasePage() {
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: "Base de données" },
  );
  const health = useEnvironmentHealth(place);
  const up =
    !health.isError && health.data?.environment.state === "up"
      ? health.data.environment
      : undefined;
  const engine = useReadEnvironmentEngine(ids.projectId, ids.environmentId, {
    query: { ...environmentQuery, enabled: up !== undefined && up.revision >= 1 },
  });

  if (!project || !environment || !place) {
    const title = missing ? "Environnement introuvable" : "Base de données";
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <PageBody>
          <PageHeading>{title}</PageHeading>
          <QueryState query={projects} loading="Chargement…" error="La base n'a pas pu se charger.">
            {() => (
              <p>
                Cet environnement n'existe pas, ou plus.{" "}
                <Link {...homeLink()} className="underline underline-offset-4">
                  Revenir aux projets
                </Link>
              </p>
            )}
          </QueryState>
        </PageBody>
      </>
    );
  }

  const apis = project.applications.filter(
    (application) =>
      application.type === "api" &&
      environment.deployments.some((deployment) => deployment.applicationId === application.id),
  );
  // The clock of the project beside the tool's: when the engine answered, by each.
  const now = engine.data?.now;
  const offset =
    now !== null && now !== undefined ? Date.parse(now) - engine.dataUpdatedAt : undefined;
  return (
    <>
      <PageTitle parts={["Base de données", environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-6">
        <PageHeading>Base de données</PageHeading>
        <section aria-labelledby="used-by" className="flex flex-col gap-2">
          <h2 id="used-by" className="text-base font-semibold">
            Utilisée par
          </h2>
          {apis.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune API n'est déployée ici.</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {apis.map((application) => {
                const look = lookOf(
                  true,
                  health.data?.applications.find((item) => item.applicationId === application.id),
                  health.isError,
                );
                return (
                  <li key={application.id}>
                    <Link
                      {...applicationLink(place, application.slug)}
                      className="hit-area inline-flex items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-sm hover:bg-row-hover"
                    >
                      <span aria-hidden className="relative flex">
                        <Server className={cn("size-4", look.tone)} />
                        <StateDisc disc={look.disc} />
                      </span>
                      {application.name}
                      <span className="sr-only">: {look.short}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {health.isError ? (
          <LoadError onRetry={health.refetch}>
            L'outil n'a pas pu vérifier cet environnement.
          </LoadError>
        ) : !health.data ? (
          <Loading>Vérification de l'environnement…</Loading>
        ) : !up ? (
          <p className="text-sm text-muted-foreground">
            Aucune API ne répond dans {environment.name} : la base ne se lit pas par elles.
          </p>
        ) : (
          <>
            <section aria-labelledby="clock" className="flex flex-col gap-1">
              <h2 id="clock" className="text-base font-semibold">
                Horloge
              </h2>
              <p className="text-sm text-muted-foreground">
                {offset === undefined || now === null || now === undefined ? (
                  "Le projet ne donne pas l'heure de sa base."
                ) : (
                  <>
                    L'heure de la base, <Time value={now} />, s'écarte de celle de l'outil de{" "}
                    <span className={cn(Math.abs(offset) > 5_000 && "text-status-waiting")}>
                      {formatMs(Math.abs(offset))}
                    </span>
                    .
                  </>
                )}
              </p>
            </section>
            <Engine ids={place} revision={up.revision} />
          </>
        )}
      </PageBody>
    </>
  );
}
