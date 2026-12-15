import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { useListEnvironmentWorkflows, useReadEnvironmentPlan } from "#src/api/generated/api";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { usePlace } from "#src/components/environment-state";
import { ChainDrawer } from "#src/components/flux/chain-drawer";
import { fluxChains } from "#src/components/flux/chains";
import { FluxChainsView } from "#src/components/flux/chains-view";
import { choiceOf, fluxGraph } from "#src/components/flux/graph";
import { LoadError, Loading, MissingEnvironment, StaleNotice } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { type Crumb, environmentCrumbs, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { unverified, upOf } from "#src/lib/environment";
import type { EnvironmentPlace } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";

const search = z.object({
  /** The workflow chosen, whose drawer is open: `wf:<app>/<slug>`. */
  sel: z.string().optional().catch(undefined),
  /** The words of the filter. */
  q: z.string().optional().catch(undefined),
  /** The application whose chains alone are shown, by its slug. */
  app: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/projects/$project/environments/$environment/flux/")({
  validateSearch: search,
  component: FluxPage,
});

/**
 * The Flux of an environment (R-flux-chaines): the chains of its workflows, from what starts each
 * to the last event, as each API describes itself.
 */
function FluxPage() {
  const { t } = useTranslation(["flow", "common"]);
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: t("common:nav.flow") },
  );

  if (!project || !environment || !place) {
    const title = missing ? t("common:missing.environment") : t("common:nav.flow");
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <MissingEnvironment query={projects} heading={title} error={t("loadFailed")} />
      </>
    );
  }
  return (
    <FluxBody
      key={`${place.projectId}/${place.environmentId}`}
      project={project}
      environment={environment}
      place={place}
      crumbs={crumbs}
    />
  );
}

/** The Flux of an environment that is there: what it reads, and its chains. */
function FluxBody({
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
  const { t } = useTranslation(["flow", "common", "events"]);
  const query = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const health = useEnvironmentHealth(place);
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: { ...environmentQuery, enabled: upOf(health) !== undefined },
  });

  const graph = useMemo(
    () =>
      fluxGraph({
        applications: project.applications,
        environment,
        plan: plan.data,
        workflows: workflows.data,
        health: health.data,
      }),
    [project.applications, environment, plan.data, workflows.data, health.data],
  );
  const model = useMemo(() => fluxChains(graph), [graph]);
  const choice = choiceOf(graph, query.sel);
  // Only a workflow has a drawer: an old link to an application or an event opens none.
  const row = choice?.kind === "workflow" ? choice.row : undefined;
  const chosen = row?.key;

  const select = (key: string) =>
    void navigate({ search: (previous) => ({ ...previous, sel: key }) });
  const close = useCallback(() => {
    void navigate({ search: (previous) => ({ ...previous, sel: undefined }) }).then(() => {
      // Back on the card that opened it, as a dialog gives the focus back.
      if (chosen) {
        document
          .querySelector<HTMLElement>(`[data-flux-card="${CSS.escape(chosen)}"]`)
          ?.focus({ preventScroll: true });
      }
    });
  }, [navigate, chosen]);
  // A card chosen by a link (« Le voir dans le flux ») comes into sight.
  useEffect(() => {
    if (chosen) {
      document
        .querySelector<HTMLElement>(`[data-flux-card="${CSS.escape(chosen)}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [chosen]);

  return (
    <>
      <PageTitle parts={[t("common:nav.flow"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <PageHeading>{t("common:nav.flow")}</PageHeading>
          <p className="text-sm text-muted-foreground">
            {t("chains", { count: model.chains.length })} ·{" "}
            {t("common:counts.workflow", { count: graph.rows.size })} ·{" "}
            {t("common:counts.event", { count: graph.events.length })}
          </p>
        </div>
        <StaleNotice query={health} why={unverified()}>
          {t("stale")}
        </StaleNotice>
        {health.data === undefined ? (
          health.isError ? (
            <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
          ) : (
            <Loading>{t("events:loading")}</Loading>
          )
        ) : plan.isPending ? (
          <Loading>{t("events:loading")}</Loading>
        ) : graph.boxes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("noApplication", { name: environment.name })}
          </p>
        ) : model.groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noApi", { name: environment.name })}</p>
        ) : (
          <FluxChainsView
            model={model}
            projectId={project.id}
            words={query.q ?? ""}
            application={query.app}
            selected={chosen}
            onWords={(words) =>
              void navigate({
                search: (previous) => ({ ...previous, q: words === "" ? undefined : words }),
                replace: true,
              })
            }
            onApplication={(slug) =>
              void navigate({ search: (previous) => ({ ...previous, app: slug }) })
            }
            onSelect={select}
          />
        )}
      </PageBody>
      {row && (
        <ChainDrawer
          row={row}
          graph={graph}
          model={model}
          read={workflows.data?.workflows.find((item) => item.slug === row.slug)}
          place={place}
          project={project.slug}
          branch={environment.branch}
          onSelect={select}
          onClose={close}
        />
      )}
    </>
  );
}
