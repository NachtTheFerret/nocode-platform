import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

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
import { usePlanFollowsDev } from "#src/components/plan-follows-dev";
import type { EnvironmentPlace } from "#src/lib/links";

export const Route = createFileRoute("/projects/$project/environments/$environment/events/")({
  component: EventsPage,
});

/**
 * The events of an environment, a row each: what emits it, what it starts, what waits for it, as
 * each API describes itself; those declared that nothing uses yet too.
 */
function EventsPage() {
  const { t } = useTranslation(["events", "common"]);
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: t("common:nav.events") },
  );

  if (!project || !environment || !place) {
    const title = missing ? t("common:missing.environment") : t("common:nav.events");
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <MissingEnvironment query={projects} heading={title} error={t("loadFailed")} />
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
  const { t } = useTranslation(["events", "common"]);
  // The descriptions alone: what each workflow emits, listens to and waits for. How the workflows
  // are doing is the Workflows page's.
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  // A deploy of Dev that adds or removes an event shows without a reload (#456).
  usePlanFollowsDev(place, environment);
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
      <PageTitle parts={[t("common:nav.events"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <div className="flex flex-col gap-1">
          <PageHeading>{t("common:nav.events")}</PageHeading>
          {plan.data && apis.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {t("common:counts.event", { count: events.length })}
            </p>
          )}
        </div>
        <StaleNotice query={plan} why={toolFailed()}>
          {t("stale")}
        </StaleNotice>
        {plan.data === undefined ? (
          plan.isError ? (
            <LoadError onRetry={plan.refetch}>{t("unreadAll")}</LoadError>
          ) : (
            <Loading>{t("loading")}</Loading>
          )
        ) : apis.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("common:noApiIn", { name: environment.name })}
          </p>
        ) : (
          <>
            {unread.length > 0 && (
              <p className="text-sm text-status-waiting">
                {t("unread", {
                  count: unread.length,
                  names: unread.map((box) => box.application!.name).join(", "),
                })}
              </p>
            )}
            {events.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("empty", { name: environment.name })}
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
