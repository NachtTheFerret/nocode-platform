import { createFileRoute, Link } from "@tanstack/react-router";
import { Settings } from "lucide-react";

import { DevDeployment } from "#src/components/dev-deployment";
import { usePlace } from "#src/components/environment-state";
import { LoadError, Loading, QueryState } from "#src/components/load-state";
import { LocalLink, useLocalKey } from "#src/components/local-link";
import {
  ApplicationCards,
  FluxAndResources,
  HealthBand,
  RunsByApplication,
} from "#src/components/overview/environment-blocks";
import { RecentFailures } from "#src/components/overview/recent-failures";
import { Tiles } from "#src/components/overview/tiles";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, HeaderAction, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { buttonVariants } from "#src/components/ui/button";
import { UNVERIFIED } from "#src/lib/environment";
import { environmentSettingsLink, type EnvironmentPlace, homeLink, runsLink } from "#src/lib/links";
import { lastLocalHealth } from "#src/lib/local/relay";
import { PROBLEM } from "#src/lib/runs";

// In `$environment/index.tsx` and not `$environment.tsx`: a route file whose name starts with
// `$` reloads the page of a browser test as it renders.
export const Route = createFileRoute("/projects/$project/environments/$environment/")({
  component: EnvironmentPage,
});

function EnvironmentPage() {
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const health = useEnvironmentHealth(place);
  // Local (ADR 0020): read by this browser, once it has the key.
  const key = useLocalKey(place?.projectId ?? "", place?.environmentId ?? "");
  // Its ids once the list of the projects names them: the address gives the identifiers.
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: "Tableau de bord" },
  );

  if (!environment) {
    const title = missing ? "Environnement introuvable" : "Environnement";
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <PageBody>
          <PageHeading>{title}</PageHeading>
          <QueryState
            query={projects}
            loading="Chargement…"
            error="L'environnement n'a pas pu se charger."
          >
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

  const local = environment.readByBrowser && place !== undefined;
  // Local not started: nothing answers on this machine. Its last values, greyed.
  const asleep =
    local &&
    health.data?.environment.state !== "up" &&
    health.data?.applications.every((application) => application.state === "unreachable") === true;
  const last = asleep && place ? lastLocalHealth(place.environmentId) : null;
  // Until this browser has the key, the card that links Local says it all; asleep, the card too,
  // when nothing was ever read.
  const hidden = (local && key === null) || (asleep && last === null);
  const data = last ?? health.data;
  const up = !health.isError && data?.environment.state === "up" ? data.environment : undefined;
  // Every API that answered nothing: what the first one says, and the key or address to mend.
  const unread =
    !health.isError && !asleep && data?.environment.state === "unread"
      ? data.environment.message
      : undefined;
  const first =
    unread === undefined
      ? undefined
      : data?.applications.find((application) => application.state !== "up");
  // Where a refused key or a wrong address is mended.
  const toSettings = (
    <Link {...environmentSettingsLink(ids)} className={buttonVariants({ variant: "ghost" })}>
      Ouvrir les réglages
    </Link>
  );
  return (
    <>
      <PageTitle parts={["Tableau de bord", environment.name, project?.name]} />
      <PageHeader
        crumbs={crumbs}
        environment={environment}
        actions={
          <HeaderAction
            icon={<Settings aria-hidden />}
            label="Réglages"
            link={environmentSettingsLink(ids)}
          />
        }
      />
      <PageBody className="gap-6">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <PageHeading>Tableau de bord</PageHeading>
          {data && !hidden && (
            <span className="text-xs text-muted-foreground">
              lu <Time value={data.checkedAt} />
            </span>
          )}
        </div>

        {/* Dev: what the executor runs, read apart from its health, which says nothing when
            Dev does not answer, and its deploy says why. */}
        {environment.deployedByTool && place && (
          <DevDeployment projectId={place.projectId} environmentId={place.environmentId} />
        )}

        {local && place && (
          <LocalLink
            projectId={place.projectId}
            environmentId={place.environmentId}
            applications={environment.deployments.flatMap((deployment) => {
              const application = project?.applications.find(
                (candidate) => candidate.id === deployment.applicationId,
              );
              return application ? [{ name: application.name, url: deployment.url }] : [];
            })}
            unreachable={asleep}
            checkedAt={health.data?.checkedAt}
            onRetry={() => void health.refetch()}
          />
        )}

        {hidden ? null : health.isError ? (
          <LoadError onRetry={health.refetch} actions={toSettings}>
            {UNVERIFIED}.
          </LoadError>
        ) : !data || !project ? (
          <Loading>Vérification de l'environnement…</Loading>
        ) : (
          <div
            className={asleep ? "flex flex-col gap-6 opacity-50 grayscale" : "contents"}
            inert={asleep}
            aria-label={asleep ? "Dernières valeurs lues de votre projet local" : undefined}
            role={asleep ? "group" : undefined}
          >
            {asleep && (
              <p className="text-sm text-muted-foreground">
                Dernières valeurs lues <Time value={last!.checkedAt} />.
              </p>
            )}
            {unread !== undefined && (
              <LoadError
                onRetry={health.refetch}
                detail={first?.message ?? unread}
                actions={toSettings}
              >
                {first ? PROBLEM[first.state as keyof typeof PROBLEM] : "Aucune API ne répond"}
              </LoadError>
            )}
            <HealthBand ids={ids} health={data} />
            {up && (
              <section aria-labelledby="runs" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <h2 id="runs" className="text-base font-semibold">
                      Runs
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Un run est une exécution d'un workflow.
                    </p>
                  </div>
                  <Link
                    {...runsLink(ids)}
                    className="hit-area text-sm underline underline-offset-4"
                  >
                    Tous les runs
                  </Link>
                </div>
                <Tiles state={up} />
                <RunsByApplication project={project} health={data} />
              </section>
            )}
            {/* Read live: nothing to show of it while Local sleeps. */}
            {up && !asleep && <RecentFailures ids={ids} state={up} />}
            <ApplicationCards
              project={project}
              ids={ids}
              environmentName={environment.name}
              health={data}
            />
            <FluxAndResources ids={ids} />
          </div>
        )}
      </PageBody>
    </>
  );
}
