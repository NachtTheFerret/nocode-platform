import { createFileRoute, Link } from "@tanstack/react-router";
import { Settings } from "lucide-react";

import { usePlace } from "#src/components/environment-state";
import { LoadError, Loading, QueryState } from "#src/components/load-state";
import { Engine } from "#src/components/overview/engine";
import {
  ApplicationCards,
  FluxAndResources,
  HealthBand,
  RunsByApplication,
} from "#src/components/overview/environment-blocks";
import { RecentFailures } from "#src/components/overview/recent-failures";
import { Tiles } from "#src/components/overview/tiles";
import { Workflows } from "#src/components/overview/workflows";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, HeaderAction, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { buttonVariants } from "#src/components/ui/button";
import { UNVERIFIED } from "#src/lib/environment";
import { environmentSettingsLink, type EnvironmentPlace, homeLink, runsLink } from "#src/lib/links";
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

  const data = health.data;
  const up = !health.isError && data?.environment.state === "up" ? data.environment : undefined;
  // Every API that answered nothing: what the first one says, and the key or address to mend.
  const unread =
    !health.isError && data?.environment.state === "unread" ? data.environment.message : undefined;
  const first =
    unread === undefined
      ? undefined
      : data?.applications.find((application) => application.state !== "up");
  // Where a refused key or a wrong address is mended.
  const toSettings = (
    <Link {...environmentSettingsLink(ids)} className={buttonVariants({ variant: "ghost" })}>
      Réglages de {environment.name}
    </Link>
  );
  return (
    <>
      <PageTitle parts={["Tableau de bord", environment.name, project?.name]} />
      <PageHeader
        crumbs={crumbs}
        environment={environment.name}
        actions={
          <HeaderAction
            icon={<Settings aria-hidden />}
            label={`Réglages de ${environment.name}`}
            link={environmentSettingsLink(ids)}
          />
        }
      />
      <PageBody className="gap-6">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <PageHeading>Tableau de bord de {environment.name}</PageHeading>
          {data && (
            <span className="text-xs text-muted-foreground">
              lu <Time value={data.checkedAt} />
            </span>
          )}
        </div>

        {health.isError ? (
          <LoadError onRetry={health.refetch} actions={toSettings}>
            {UNVERIFIED}.
          </LoadError>
        ) : !data || !project ? (
          <Loading>Vérification de l'environnement…</Loading>
        ) : (
          <>
            {unread !== undefined && (
              <LoadError
                onRetry={health.refetch}
                detail={first?.message ?? unread}
                actions={toSettings}
              >
                {first ? PROBLEM[first.state as keyof typeof PROBLEM] : "Aucune API ne répond"}
              </LoadError>
            )}
            <HealthBand ids={ids} name={environment.name} health={data} />
            {up && (
              <section aria-labelledby="runs" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <h2 id="runs" className="text-base font-semibold">
                      Runs de {environment.name}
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
            {up && (
              // The failures beside the workflows only when the table of the workflows still fits
              // beside them: 56rem (where its panel takes the table), the 22rem of the failures and
              // the gap. Each as tall as it is: the shorter is not stretched empty.
              <div className="grid grid-cols-1 items-start gap-6 @7xl/page:grid-cols-[minmax(0,1fr)_22rem]">
                <Workflows ids={ids} state={up} />
                <RecentFailures ids={ids} state={up} />
              </div>
            )}
            <ApplicationCards
              project={project}
              ids={ids}
              environmentName={environment.name}
              health={data}
            />
            <FluxAndResources ids={ids} />
            {up && <Engine ids={ids} revision={up.revision} />}
          </>
        )}
      </PageBody>
    </>
  );
}
