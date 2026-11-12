import { createFileRoute, Link } from "@tanstack/react-router";
import { List, Settings } from "lucide-react";

import { useEnvironmentState, usePlace } from "#src/components/environment-state";
import { LoadError, Loading, QueryState } from "#src/components/load-state";
import { Engine } from "#src/components/overview/engine";
import { RecentFailures } from "#src/components/overview/recent-failures";
import { Tiles } from "#src/components/overview/tiles";
import { Workflows } from "#src/components/overview/workflows";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, HeaderAction, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { buttonVariants } from "#src/components/ui/button";
import { UNVERIFIED, upOf } from "#src/lib/environment";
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
  const state = useEnvironmentState(place);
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

  const up = upOf(state);
  // An environment that refuses or does not answer has no runs to read: no way to a page that
  // would only fail.
  const problem = state.isError || (state.data !== undefined && state.data.state !== "up");
  // Where a refused key or a wrong address is mended.
  const toSettings = (
    <Link {...environmentSettingsLink(ids)} className={buttonVariants({ variant: "ghost" })}>
      Réglages de {environment.name}
    </Link>
  );
  return (
    <>
      <PageTitle parts={[environment.name, project?.name]} />
      <PageHeader
        crumbs={crumbs}
        environment={environment.name}
        actions={
          <>
            {!problem && (
              <HeaderAction
                icon={<List aria-hidden />}
                label="Tous les runs"
                link={runsLink(ids)}
              />
            )}
            <HeaderAction
              icon={<Settings aria-hidden />}
              label={`Réglages de ${environment.name}`}
              link={environmentSettingsLink(ids)}
            />
          </>
        }
      />
      <PageBody className="gap-6">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <PageHeading>{environment.name}</PageHeading>
          {/* An address is one long token: it wraps anywhere rather than widening the page. */}
          <code className="min-w-0 font-mono text-xs wrap-anywhere text-muted-foreground">
            {environment.url}
          </code>
          {up && (
            <span className="text-xs text-muted-foreground">
              API d'administration v1, révision {up.revision}
            </span>
          )}
        </div>

        {state.isError ? (
          <LoadError onRetry={state.refetch} actions={toSettings}>
            {UNVERIFIED}.
          </LoadError>
        ) : state.data && state.data.state !== "up" ? (
          <LoadError onRetry={state.refetch} detail={state.data.message} actions={toSettings}>
            {PROBLEM[state.data.state]}
          </LoadError>
        ) : !up ? (
          <Loading>Vérification de l'environnement…</Loading>
        ) : (
          <>
            <Tiles state={up} />
            <Engine ids={ids} revision={up.revision} />
            {/* The failures beside the workflows only when the table of the workflows still fits
                beside them: 56rem (where its panel takes the table), the 22rem of the failures and
                the gap. Each as tall as it is: the shorter is not stretched empty. */}
            <div className="grid grid-cols-1 items-start gap-6 @7xl/page:grid-cols-[minmax(0,1fr)_22rem]">
              <Workflows ids={ids} state={up} />
              <RecentFailures ids={ids} state={up} />
            </div>
          </>
        )}
      </PageBody>
    </>
  );
}
