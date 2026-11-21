import { createFileRoute, Link } from "@tanstack/react-router";
import { Clock, Server } from "lucide-react";

import { useReadEnvironmentEngine } from "#src/api/generated/api";
import { usePlace } from "#src/components/environment-state";
import { LoadError, Loading, MissingEnvironment, StaleNotice } from "#src/components/load-state";
import { Engine } from "#src/components/overview/engine";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { lookOf, StateDisc, useEnvironmentHealth } from "#src/components/sidebar-place";
import { lastUpOf, STALE_HEALTH, UNVERIFIED } from "#src/lib/environment";
import { formatMs } from "#src/lib/format";
import { applicationLink, type EnvironmentPlace } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { cn } from "#src/lib/utils";

/** How far the clock of the database may drift from this browser's before the page says so. */
const CLOCK_SKEW_MS = 5000;

export const Route = createFileRoute("/projects/$project/environments/$environment/database/")({
  component: DatabasePage,
});

/**
 * The database of an environment, which its APIs share: the engine that runs there (its outbox, its
 * late wake-ups, its leases, its workers), and the APIs that use it. Its clock is told only when it
 * is far from this browser's, which the page reads the dates by: the dates of the runs and of the
 * wake-ups would look off by as much.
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
  // The data first: the last check that found an API up keeps the engine on the page while a later
  // one fails, which is said above it; the engine reads on by itself.
  const up = lastUpOf(health.data);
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
          <MissingEnvironment query={projects} error="La base n'a pas pu se charger." />
        </PageBody>
      </>
    );
  }

  const apis = project.applications.filter(
    (application) =>
      application.type === "api" &&
      environment.deployments.some((deployment) => deployment.applicationId === application.id),
  );
  // The clock of the database beside this browser's, which stamps `dataUpdatedAt`, when the engine
  // answered: told past 5 s only.
  const now = engine.data?.now;
  const offset =
    now !== null && now !== undefined ? Date.parse(now) - engine.dataUpdatedAt : undefined;
  const skewed = offset !== undefined && Math.abs(offset) > CLOCK_SKEW_MS;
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
        {!health.data ? (
          health.isError ? (
            <LoadError onRetry={health.refetch}>{UNVERIFIED}.</LoadError>
          ) : (
            <Loading>Vérification de l'environnement…</Loading>
          )
        ) : (
          <>
            <StaleNotice query={health} why={UNVERIFIED}>
              {STALE_HEALTH}
            </StaleNotice>
            {!up ? (
              <p className="text-sm text-muted-foreground">
                Aucune API ne répond dans {environment.name} : la base ne se lit pas par elles.
              </p>
            ) : (
              <>
                {skewed && (
                  <p className="flex items-start gap-2 text-sm text-status-waiting">
                    <Clock aria-hidden className="mt-0.5 size-4 shrink-0" />
                    <span>
                      L'horloge de la base {offset > 0 ? "avance" : "retarde"} de{" "}
                      {formatMs(Math.abs(offset))} sur celle de ce navigateur : les dates des runs
                      et des réveils peuvent sembler décalées d'autant.
                    </span>
                  </p>
                )}
                <Engine ids={place} revision={up.revision} />
              </>
            )}
          </>
        )}
      </PageBody>
    </>
  );
}
