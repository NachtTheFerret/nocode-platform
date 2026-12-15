import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";

import { useReadEnvironmentPlan } from "#src/api/generated/api";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { usePlace } from "#src/components/environment-state";
import { EventsList } from "#src/components/events-list";
import { eventsOf, fluxGraph } from "#src/components/flux/graph";
import {
  LoadError,
  Loading,
  MissingEnvironment,
  StaleNotice,
  toolFailed,
} from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { type Crumb, environmentCrumbs, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { countOf } from "#src/lib/format";
import type { EnvironmentPlace } from "#src/lib/links";

export const Route = createFileRoute("/projects/$project/environments/$environment/events/")({
  component: EventsPage,
});

/**
 * The events of an environment, a row each: what emits it, what it starts, what waits for it, as
 * each API describes itself; those declared that nothing uses yet too.
 */
function EventsPage() {
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: "Événements" },
  );

  if (!project || !environment || !place) {
    const title = missing ? "Environnement introuvable" : "Événements";
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <MissingEnvironment
          query={projects}
          heading={title}
          error="Les événements n'ont pas pu se charger."
        />
      </>
    );
  }
  return (
    <EventsBody
      key={`${place.projectId}/${place.environmentId}`}
      project={project}
      environment={environment}
      place={place}
      crumbs={crumbs}
    />
  );
}

function EventsBody({
  project,
  environment,
  place,
  crumbs,
}: {
  project: Project;
  environment: Environment;
  place: EnvironmentPlace;
  crumbs: Crumb[];
}) {
  // The descriptions alone: what each workflow emits, listens to and waits for. How the workflows
  // are doing is the Workflows page's.
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const graph = useMemo(
    () =>
      fluxGraph({
        applications: project.applications,
        environment,
        plan: plan.data,
        workflows: undefined,
        health: undefined,
      }),
    [project.applications, environment, plan.data],
  );
  const events = useMemo(() => eventsOf(graph, plan.data), [graph, plan.data]);
  const apis = graph.boxes.filter((box) => box.kind === "api");
  // An API whose description could not be read: its events are not known, which the page says.
  const unread = apis.filter((box) => !box.described);

  return (
    <>
      <PageTitle parts={["Événements", environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <div className="flex flex-col gap-1">
          <PageHeading>Événements</PageHeading>
          {plan.data && apis.length > 0 && (
            <p className="text-sm text-muted-foreground">{countOf(events.length, "événement")}</p>
          )}
        </div>
        <StaleNotice query={plan} why={toolFailed()}>
          Les descriptions n'ont pas pu être relues : les événements sont montrés tels qu'ils
          étaient.
        </StaleNotice>
        {plan.data === undefined ? (
          plan.isError ? (
            <LoadError onRetry={plan.refetch}>
              Les descriptions des API n'ont pas pu se lire.
            </LoadError>
          ) : (
            <Loading>Lecture des descriptions…</Loading>
          )
        ) : apis.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Aucune API n'est déployée dans {environment.name}.
          </p>
        ) : (
          <>
            {unread.length > 0 && (
              <p className="text-sm text-status-waiting">
                {unread.length === 1
                  ? `La description de ${unread[0]!.application!.name} n'a pas pu se lire : ses événements manquent.`
                  : `Les descriptions de ${unread.map((box) => box.application!.name).join(", ")} n'ont pas pu se lire : leurs événements manquent.`}
              </p>
            )}
            {events.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Aucun événement : les workflows de {environment.name} n'en émettent ni n'en
                attendent, et aucune API n'en déclare.
              </p>
            ) : (
              <EventsList events={events} place={place} apps={apis.length > 1} />
            )}
          </>
        )}
      </PageBody>
    </>
  );
}
