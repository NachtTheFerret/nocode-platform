import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { z } from "zod";

import { useListEnvironmentWorkflows, useReadEnvironmentPlan } from "#src/api/generated/api";
import { usePlace } from "#src/components/environment-state";
import { FluxCanvas, NUDGE } from "#src/components/flux/canvas";
import { FluxList, FluxPanel } from "#src/components/flux/details";
import { DATABASE, fluxGraph, relatedTo } from "#src/components/flux/graph";
import { GEOMETRY, layoutFlux } from "#src/components/flux/layout";
import { useFluxPositions } from "#src/components/flux/positions";
import { LoadError, Loading, QueryState } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { Segmented } from "#src/components/ui/segmented";
import { countOf } from "#src/lib/format";
import {
  applicationLink,
  databaseLink,
  type EnvironmentPlace,
  homeLink,
  workflowLink,
} from "#src/lib/links";
import { usePhone } from "#src/lib/media";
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

/**
 * The Flux of an environment: its applications, their workflows and the events between them, as
 * each API describes itself; on a canvas, or as a list (always on a phone).
 */
function FluxPage() {
  const params = Route.useParams();
  const query = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const phone = usePhone();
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
  const health = useEnvironmentHealth(place);
  const up = !health.isError && health.data?.environment.state === "up";
  const plan = useReadEnvironmentPlan(ids.projectId, ids.environmentId, {
    query: { enabled: place !== undefined, retry: false, staleTime: 60_000 },
  });
  const workflows = useListEnvironmentWorkflows(ids.projectId, ids.environmentId, {
    query: { ...environmentQuery, enabled: up },
  });
  // Where the viewers of the project left its boxes: moved here at once, saved after.
  const kept = useFluxPositions(ids.projectId, place !== undefined);

  if (!project || !environment || !place) {
    const title = missing ? "Environnement introuvable" : "Flux";
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <PageBody>
          <PageHeading>{title}</PageHeading>
          <QueryState query={projects} loading="Chargement…" error="Le flux n'a pas pu se charger.">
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

  const graph = fluxGraph({
    applications: project.applications,
    environment,
    plan: plan.data,
    workflows: workflows.data,
    health: health.data,
  });
  // Rows and headers of 44 px on a touch screen, which the layout makes room for.
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const layout = layoutFlux(
    graph,
    coarse ? { ...GEOMETRY, header: 44, row: 44 } : GEOMETRY,
    kept.positions,
  );
  const selection = query.sel;
  const related = relatedTo(graph, selection);
  const list = phone || query.view === "list";
  const select = (key: string | undefined) =>
    void navigate({ search: (previous) => ({ ...previous, sel: key }) });
  const open = (key: string) => {
    if (key === DATABASE) {
      void navigate(databaseLink(place));
    } else if (key.startsWith("app:")) {
      void navigate(applicationLink(place, key.slice("app:".length)));
    } else if (key.startsWith("wf:")) {
      // `wf:<app>/<slug>`: the page of the workflow is by its slug.
      void navigate(workflowLink(place, key.slice(key.indexOf("/") + 1)));
    }
  };
  const apis = graph.boxes.filter((box) => box.kind !== "database").length;
  // A box chosen moves by a step with the buttons of its panel.
  const chosen = graph.boxes.find((box) => box.key === selection);
  const nudge = (dx: number, dy: number) => {
    const rect = chosen ? layout.boxes.get(chosen.key) : undefined;
    if (chosen && rect) {
      kept.move(chosen, { x: rect.x + dx * NUDGE, y: rect.y + dy * NUDGE });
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
              {countOf(apis, "application")} · {countOf(graph.rows.size, "workflow")} ·{" "}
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
        {health.isError ? (
          <LoadError onRetry={health.refetch}>
            L'outil n'a pas pu vérifier cet environnement.
          </LoadError>
        ) : !health.data || plan.isPending || !kept.loaded ? (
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
              onMove={kept.move}
              onReorganize={Object.keys(kept.positions).length > 0 ? kept.reorganize : undefined}
              unsaved={kept.failed}
              onRetry={kept.retry}
            >
              {selection ? (
                <FluxPanel
                  graph={graph}
                  selection={selection}
                  health={health.data}
                  place={place}
                  onClose={() => select(undefined)}
                  onNudge={chosen ? nudge : undefined}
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
