import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { z } from "zod";

import { useListEnvironmentWorkflows, useReadEnvironmentPlan } from "#src/api/generated/api";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { usePlace } from "#src/components/environment-state";
import { FluxCanvas, nudged } from "#src/components/flux/canvas";
import { FluxList, FluxPanel, pageOf } from "#src/components/flux/details";
import { choiceOf, fluxGraph, relatedTo } from "#src/components/flux/graph";
import { GEOMETRY, layoutFlux } from "#src/components/flux/layout";
import { useFluxPositions } from "#src/components/flux/positions";
import { LoadError, Loading, MissingEnvironment, StaleNotice } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { type Crumb, environmentCrumbs, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { Segmented } from "#src/components/ui/segmented";
import { UNVERIFIED, upOf } from "#src/lib/environment";
import { countOf } from "#src/lib/format";
import type { EnvironmentPlace } from "#src/lib/links";
import { COARSE, useMediaQuery, usePhone } from "#src/lib/media";
import { environmentQuery } from "#src/lib/polling";

const search = z.object({
  /** What is chosen: `app:<slug>`, `wf:<app>/<slug>`, `event:<name>`, `db`. */
  sel: z.string().optional().catch(undefined),
  /** The Flux as a list rather than a canvas. */
  view: z.enum(["list"]).optional().catch(undefined),
});

export const Route = createFileRoute("/projects/$project/environments/$environment/flux/")({
  validateSearch: search,
  component: FluxPage,
});

/** Rows and headers of 44 px on a touch screen, which the layout makes room for. */
const TOUCH = { ...GEOMETRY, header: 44, row: 44 };

/**
 * The Flux of an environment: its applications, their workflows and the events between them, as
 * each API describes itself; on a canvas, or as a list (always on a phone).
 */
function FluxPage() {
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: "Flux" },
  );

  if (!project || !environment || !place) {
    const title = missing ? "Environnement introuvable" : "Flux";
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <PageBody>
          <PageHeading>{title}</PageHeading>
          <MissingEnvironment query={projects} error="Le flux n'a pas pu se charger." />
        </PageBody>
      </>
    );
  }
  // A body per place: the boxes moved in one, and the view of its canvas, never show in another.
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

/**
 * The Flux of an environment that is there: what it reads, and what is drawn of it, computed again
 * only when what it is drawn from changes (not at each move of the pointer over the canvas).
 */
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
  const query = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const phone = usePhone();
  const coarse = useMediaQuery(COARSE);
  const health = useEnvironmentHealth(place);
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: { ...environmentQuery, enabled: upOf(health) !== undefined },
  });
  // Where the viewers of the project left its boxes: moved here at once, saved after.
  const kept = useFluxPositions(place.projectId);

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
  const layout = useMemo(
    () => layoutFlux(graph, coarse ? TOUCH : GEOMETRY, kept.positions),
    [graph, coarse, kept.positions],
  );
  const selection = query.sel;
  const choice = useMemo(() => choiceOf(graph, selection), [graph, selection]);
  const related = useMemo(() => relatedTo(graph, choice), [graph, choice]);
  const list = phone || query.view === "list";
  const select = (key: string | undefined) =>
    void navigate({ search: (previous) => ({ ...previous, sel: key }) });
  const open = (key: string) => {
    const page = pageOf(place, choiceOf(graph, key));
    if (page) {
      void navigate(page);
    }
  };
  const applications = graph.boxes.filter((box) => box.kind !== "database").length;
  // A box chosen, the database too, moves by a step with the buttons of its panel; none moves while
  // the layout kept for the project could not be read.
  const movable = kept.unread ? undefined : kept.move;
  const chosen =
    choice?.kind === "application" || choice?.kind === "database" ? choice.box : undefined;
  const nudge = (dx: number, dy: number) => {
    const rect = chosen ? layout.boxes.get(chosen.key) : undefined;
    if (chosen && rect) {
      kept.move(chosen, nudged(rect, dx, dy));
    }
  };

  return (
    <>
      <PageTitle parts={["Flux", environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <PageHeading>Flux</PageHeading>
            <p className="text-sm text-muted-foreground">
              {countOf(applications, "application")} · {countOf(graph.rows.size, "workflow")} ·{" "}
              {countOf(graph.events.length, "événement")}
            </p>
          </div>
          {!phone && (
            <Segmented
              label="Le flux en"
              size="sm"
              value={query.view ?? "canvas"}
              options={[
                { value: "canvas", label: "Canevas" },
                { value: "list", label: "Liste" },
              ]}
              onChange={(value) =>
                void navigate({
                  search: (previous) => ({
                    ...previous,
                    view: value === "list" ? "list" : undefined,
                  }),
                })
              }
            />
          )}
        </div>
        {/* Always here, empty while the checks go well: the canvas under it is never drawn anew. */}
        <StaleNotice query={health} why={UNVERIFIED}>
          L'état de l'environnement n'a pas pu être relu : le flux est montré tel qu'il était.
        </StaleNotice>
        {health.data === undefined ? (
          health.isError ? (
            <LoadError onRetry={health.refetch}>{UNVERIFIED}.</LoadError>
          ) : (
            <Loading>Lecture des descriptions…</Loading>
          )
        ) : plan.isPending || !kept.loaded ? (
          <Loading>Lecture des descriptions…</Loading>
        ) : graph.boxes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Aucune application n'est déployée dans {environment.name}.
          </p>
        ) : list ? (
          <FluxList graph={graph} place={place} />
        ) : (
          <>
            <Link
              to="."
              search={(previous: Record<string, unknown>) => ({
                ...previous,
                view: "list" as const,
              })}
              className="sr-only focus:not-sr-only focus:self-start focus:underline"
            >
              Lire le flux en liste
            </Link>
            <FluxCanvas
              graph={graph}
              layout={layout}
              health={health.data}
              failed={health.isError}
              selection={selection}
              related={related}
              onSelect={select}
              onOpen={open}
              onMove={movable}
              onReorganize={Object.keys(kept.positions).length > 0 ? kept.reorganize : undefined}
              unsaved={kept.failed}
              onRetry={kept.retry}
              unread={kept.unread}
              reloading={kept.reloading}
              onReload={kept.reload}
            >
              {selection ? (
                <FluxPanel
                  graph={graph}
                  choice={choice}
                  health={health.data}
                  failed={health.isError}
                  place={place}
                  onClose={() => select(undefined)}
                  onNudge={chosen && movable ? nudge : undefined}
                />
              ) : (
                <p className="pointer-events-none absolute top-3 right-3 rounded-md border bg-popover px-3 py-2 text-xs text-muted-foreground shadow-sm">
                  Choisissez une boîte, un workflow ou un événement pour voir ses liens.
                </p>
              )}
            </FluxCanvas>
          </>
        )}
      </PageBody>
    </>
  );
}
