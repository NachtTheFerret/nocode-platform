import { RUN_STATUSES, runStatusSchema } from "@repo/schemas";
import { keepPreviousData } from "@tanstack/react-query";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, ArrowUp, Pause, Radio, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";

import { useListEnvironmentRuns, useListEnvironmentWorkflows } from "#src/api/generated/api";
import { useEnvironmentOf } from "#src/components/environment-state";
import { FilterMenu } from "#src/components/filter-menu";
import { LoadError, Loading } from "#src/components/load-state";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { RunPeek } from "#src/components/run-peek";
import { RunsTable } from "#src/components/runs-table";
import { RunStatusIcon } from "#src/components/status";
import { Button } from "#src/components/ui/button";
import { announce } from "#src/lib/announce";
import { copyText } from "#src/lib/clipboard";
import { KEYMAP, useShortcut } from "#src/lib/keymap";
import { type Preferences, setPreferences, usePreferences } from "#src/lib/preferences";
import { failureOf, RUN_STATUS, retryUnlessEnvironment } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

const search = z.object({
  workflow: z.string().optional().catch(undefined),
  status: runStatusSchema.optional().catch(undefined),
  /** The last run of the previous page. */
  after: z.uuid().optional().catch(undefined),
  /** The run open in the side pane. */
  run: z.uuid().optional().catch(undefined),
});

// In `runs/index.tsx`: the page of a run is `runs/$runId/`.
export const Route = createFileRoute("/projects/$projectId/environments/$environmentId/runs/")({
  validateSearch: search,
  // Another environment is another list: nothing of the previous one stays, not even its rows
  // shown while the new ones load.
  remountDeps: ({ params }) => params,
  component: RunsPage,
});

/**
 * The statuses a project filters on today. `paused` comes with the actions on runs (conception,
 * phase 3, step 3): a project before them answers 400 to `status=paused`.
 */
const FILTERED_STATUSES = RUN_STATUSES.filter((status) => status !== "paused");

/** After a control that goes away when used, the focus goes to the heading of the page. */
function focusHeading() {
  requestAnimationFrame(() => document.querySelector<HTMLElement>("main h1")?.focus());
}

type Live = Preferences["live"];

/**
 * The pace the live mode had when the viewer stopped it here: started again, it takes it back. For
 * the time the tab is open; the preferences keep only the current pace.
 */
let resume: Exclude<Live, 0> = 5;

const numbers = new Intl.NumberFormat("fr-FR");

function RunsPage() {
  const { projectId, environmentId } = Route.useParams();
  const query = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const router = useRouter();
  const preferences = usePreferences();
  const { project, environment } = useEnvironmentOf(projectId, environmentId);
  const params = { projectId, environmentId };

  const live = preferences.live > 0 && query.after === undefined;
  const runs = useListEnvironmentRuns(
    projectId,
    environmentId,
    {
      workflow: query.workflow,
      status: query.status,
      after: query.after,
      limit: preferences.pageSize,
    },
    {
      query: {
        retry: retryUnlessEnvironment,
        placeholderData: keepPreviousData,
        refetchInterval: live ? preferences.live * 1000 : false,
      },
    },
  );
  const workflows = useListEnvironmentWorkflows(projectId, environmentId, {
    query: { retry: retryUnlessEnvironment },
  });

  // Live, new runs come above without pushing the rows away: a pill says how many, and shows them.
  const listKey = JSON.stringify([
    projectId,
    environmentId,
    query.workflow,
    query.status,
    query.after,
    preferences.pageSize,
  ]);
  const [shown, setShown] = useState<{ key: string; ids: Set<string> } | null>(null);
  const data = runs.isPlaceholderData ? undefined : runs.data;
  // The first read of a list sets what it shows: during the render, as React stores what an
  // earlier render saw, never in an effect that would render twice. And when none of the rows
  // shown is left on the page (they finished, or were pushed out), the page shows what it has.
  if (
    data &&
    (shown?.key !== listKey ||
      (data.runs.length > 0 && !data.runs.some((run) => shown.ids.has(run.id))))
  ) {
    setShown({ key: listKey, ids: new Set(data.runs.map((run) => run.id)) });
  }
  const ids = shown?.key === listKey ? shown.ids : undefined;
  const newcomers = data && ids ? data.runs.filter((run) => !ids.has(run.id)) : [];
  const rows = useMemo(
    () =>
      runs.data ? (ids ? runs.data.runs.filter((run) => ids.has(run.id)) : runs.data.runs) : [],
    [runs.data, ids],
  );

  // The runs whose status changed since the last read, marked a moment.
  const [seen, setSeen] = useState(runs.data);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  if (runs.data !== seen) {
    const before = new Map(seen?.runs.map((run) => [run.id, run.status]));
    setSeen(runs.data);
    setFresh(
      new Set(
        (runs.data?.runs ?? [])
          .filter((run) => before.has(run.id) && before.get(run.id) !== run.status)
          .map((run) => run.id),
      ),
    );
  }
  useEffect(() => {
    if (fresh.size === 0) {
      return;
    }
    const timer = setTimeout(() => setFresh(new Set()), 1500);
    return () => clearTimeout(timer);
  }, [fresh]);

  const filter = (change: Partial<z.infer<typeof search>>) => {
    void navigate({ search: (previous) => ({ ...previous, ...change, after: undefined }) });
    focusHeading();
  };
  // The same list with another run beside it: the page stays where it is.
  const select = (id: string | undefined) =>
    navigate({
      search: (previous) => ({ ...previous, run: id }),
      replace: true,
      resetScroll: false,
    });
  const close = () => {
    const was = query.run;
    void select(undefined);
    // Back to the row it was opened from, or to the heading when that row is no longer on the page.
    requestAnimationFrame(() =>
      (
        document.querySelector<HTMLElement>(`[data-run="${was}"]`) ??
        document.querySelector<HTMLElement>("main h1")
      )?.focus(),
    );
  };
  const open = (id: string) =>
    navigate({
      to: "/projects/$projectId/environments/$environmentId/runs/$runId",
      params: { ...params, runId: id },
    });
  const linkOf = (id: string) =>
    router.buildLocation({
      to: "/projects/$projectId/environments/$environmentId/runs/$runId",
      params: { ...params, runId: id },
    }).href;
  // The cursor of the list read for these filters: never that of the previous ones, shown while
  // the new list loads, which would skip its runs newer than it.
  const next = data?.next ?? undefined;
  const older = () => {
    if (next) {
      void navigate({ search: (previous) => ({ ...previous, after: next }) });
      focusHeading();
    }
  };

  const move = (by: number) => {
    if (rows.length === 0) {
      return;
    }
    const index = rows.findIndex((run) => run.id === query.run);
    const target = rows[Math.min(rows.length - 1, Math.max(0, index < 0 ? 0 : index + by))]!;
    void select(target.id);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-run="${target.id}"]`)?.focus(),
    );
  };
  useShortcut(KEYMAP.next, () => move(1));
  useShortcut(KEYMAP.previous, () => move(-1));
  // Enter opens the run from its row, which has the focus: never from a button or a link.
  useShortcut(KEYMAP.close, close, query.run !== undefined);
  useShortcut(
    KEYMAP.copy,
    async () =>
      query.run &&
      announce((await copyText(query.run)) ? "Identifiant copié" : "La copie a échoué"),
    query.run !== undefined,
  );
  useShortcut(KEYMAP.newer, () => filter({}), query.after !== undefined);
  useShortcut(KEYMAP.older, older, next !== undefined);
  useShortcut(KEYMAP.refresh, () => runs.refetch());

  const crumbs = [
    { label: "Projets", link: { to: "/" } as const },
    {
      label: project?.name ?? "Projet",
      link: { to: "/projects/$projectId", params: { projectId } } as const,
    },
    {
      label: environment?.name ?? "Environnement",
      link: { to: "/projects/$projectId/environments/$environmentId", params } as const,
    },
    { label: "Runs" },
  ];
  const filtered = query.workflow !== undefined || query.status !== undefined;
  const count = rows.length;

  return (
    <>
      <title>{`Runs · ${environment?.name ?? ""}`}</title>
      <PageHeader
        crumbs={crumbs}
        environment={environment?.name}
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={preferences.live > 0}
              title={
                preferences.live > 0
                  ? `Relue toutes les ${preferences.live} s : cliquer pour arrêter`
                  : `Arrêté : cliquer pour relire toutes les ${resume} s`
              }
              onClick={() => {
                if (preferences.live > 0) {
                  resume = preferences.live as Exclude<Live, 0>;
                }
                setPreferences({ live: preferences.live > 0 ? 0 : resume });
              }}
              className={cn(live && "text-status-completed")}
            >
              {preferences.live > 0 ? <Radio aria-hidden /> : <Pause aria-hidden />}
              {preferences.live > 0 ? `Direct · ${preferences.live} s` : "Direct arrêté"}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Relire maintenant (R)"
              title="Relire maintenant (R)"
              onClick={() => runs.refetch()}
            >
              <RefreshCw
                aria-hidden
                className={cn(runs.isFetching && "motion-safe:animate-spin")}
              />
            </Button>
          </>
        }
      />
      <div className={cn("grid", query.run && "lg:grid-cols-[minmax(0,1fr)_28rem]")}>
        <div className="min-w-0 space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <PageHeading className="mr-2 text-xl">Runs</PageHeading>
            <FilterMenu
              label="Workflow"
              value={query.workflow}
              onChange={(workflow) => filter({ workflow })}
              state={workflows.data ? "ready" : workflows.isPending ? "loading" : "error"}
              options={(workflows.data?.workflows ?? []).map((workflow) => ({
                value: workflow.slug,
                label: workflow.slug,
              }))}
            />
            <FilterMenu
              label="Statut"
              value={query.status}
              onChange={(status) => filter({ status: runStatusSchema.safeParse(status).data })}
              options={FILTERED_STATUSES.map((status) => ({
                value: status,
                label: RUN_STATUS[status].label,
                icon: <RunStatusIcon status={status} className="size-3.5" />,
              }))}
            />
            {filtered && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => filter({ workflow: undefined, status: undefined })}
              >
                Tout effacer
              </Button>
            )}
            <span role="status" className="ml-auto text-xs text-muted-foreground">
              {runs.isPlaceholderData
                ? "Chargement…"
                : runs.data
                  ? `${count} run${count > 1 ? "s" : ""} sur cette page, du plus récent au plus ancien`
                  : ""}
            </span>
          </div>

          {/* A live region that is always there, so that a screen reader says the pill as it comes;
              out of the flow while it is empty. */}
          <div role="status" className={newcomers.length > 0 ? "flex justify-center" : "sr-only"}>
            {newcomers.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (data) {
                    setShown({ key: listKey, ids: new Set(data.runs.map((run) => run.id)) });
                  }
                  focusHeading();
                }}
                className="flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-sm text-primary hover:bg-primary/15"
              >
                <ArrowUp aria-hidden className="size-3.5" />
                {newcomers.length > 1
                  ? `${numbers.format(newcomers.length)} nouveaux runs : les afficher`
                  : "1 nouveau run : l'afficher"}
              </button>
            )}
          </div>

          {!runs.data ? (
            runs.isPending ? (
              <Loading>Chargement des runs…</Loading>
            ) : (
              <LoadError onRetry={runs.refetch}>{failureOf(runs.error)}</LoadError>
            )
          ) : (
            <>
              {runs.isError && (
                <p role="status" className="text-sm text-status-waiting">
                  {failureOf(runs.error)} : la liste est montrée telle qu'elle était.
                </p>
              )}
              {/* Empty when the page of the project is: never for runs kept behind the pill. The
                  empty page of the previous filters, while the new ones load, says nothing of
                  these. */}
              {runs.data.runs.length === 0 && runs.isPlaceholderData ? (
                <Loading>Chargement des runs…</Loading>
              ) : runs.data.runs.length === 0 ? (
                <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
                  {filtered ? (
                    <>
                      Aucun run avec ces filtres.{" "}
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() => filter({ workflow: undefined, status: undefined })}
                      >
                        Retirer les filtres
                      </Button>
                    </>
                  ) : query.after ? (
                    "Plus aucun run plus ancien."
                  ) : (
                    "Aucun run pour l'instant : ils apparaîtront ici dès que l'application en lancera."
                  )}
                </div>
              ) : (
                <div className="rounded-xl border bg-card">
                  <RunsTable
                    runs={rows}
                    selected={query.run}
                    fresh={fresh}
                    stale={runs.isPlaceholderData}
                    onSelect={(id) => select(id)}
                    onOpen={open}
                    linkOf={linkOf}
                    onFilterWorkflow={(workflow) => filter({ workflow })}
                  />
                </div>
              )}
              <nav aria-label="Pages de runs" className="flex items-center gap-2 text-sm">
                {query.after && (
                  <Button variant="outline" size="sm" onClick={() => filter({})}>
                    <ArrowLeft aria-hidden /> Les plus récents
                  </Button>
                )}
                {next && (
                  <Button variant="outline" size="sm" onClick={older}>
                    Runs plus anciens <ArrowRight aria-hidden />
                  </Button>
                )}
                {query.after && preferences.live > 0 && (
                  <span className="text-xs text-muted-foreground">
                    Le direct ne relit que la première page.
                  </span>
                )}
              </nav>
            </>
          )}
        </div>
        {query.run && (
          // Beside the list on a wide screen, under it on a narrow one: never over it.
          <div className="border-t lg:sticky lg:top-12 lg:h-[calc(100dvh-3rem)] lg:border-t-0">
            <RunPeek
              projectId={projectId}
              environmentId={environmentId}
              runId={query.run}
              onClose={close}
            />
          </div>
        )}
      </div>
    </>
  );
}
