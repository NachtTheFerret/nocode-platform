import { keepPreviousData } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Activity, AppWindow, ChartColumn, CircleX, Server } from "lucide-react";

import { useReadEnvironmentRunStats } from "#src/api/generated/api";
import type { AdminRunStats, Environment, Project } from "#src/api/generated/api.schemas";
import { LoadError, Loading, StaleNotice } from "#src/components/load-state";
import {
  LaunchesChart,
  NO_RUN_STATS,
  NotCounted,
  STATS_REVISION,
} from "#src/components/overview/run-charts";
import type { UpState } from "#src/components/overview/tiles";
import { Panel, PanelQuery } from "#src/components/panel";
import { lookOf, StateDisc, type useEnvironmentHealth } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { STALE_HEALTH, UNVERIFIED, upOf } from "#src/lib/environment";
import { countOf, formatCount, ofName } from "#src/lib/format";
import {
  applicationLink,
  type EnvironmentPlace,
  environmentSettingsLink,
  runsLink,
  workflowsLink,
} from "#src/lib/links";
import { statsQuery } from "#src/lib/polling";
import { usePreference } from "#src/lib/preferences";
import { PROBLEM } from "#src/lib/runs";
import { PERIODS, windowStart } from "#src/lib/stats";
import { useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** The statuses of a run not finished, as the overview counts them. */
const UNFINISHED = ["pending", "running", "sleeping", "waiting"] as const;

const percents = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1 });

/**
 * How an environment is doing (F-monitoring, one environment at a time, the one of the sidebar):
 * each of its applications in detail, what its runs wait for now, then its runs by the hour and
 * its failures by workflow over 24 hours. Nothing twice: the numbers of the last 24 hours are
 * those of the charts.
 */
export function Monitoring({
  project,
  environment,
  place,
  health,
}: {
  project: Project;
  environment: Environment;
  place: EnvironmentPlace;
  health: ReturnType<typeof useEnvironmentHealth>;
}) {
  // Only a check that answers now: a failed one keeps figures that no longer hold.
  const up = upOf(health);
  const none = !health.isError && health.data?.environment.state === "none";
  return (
    <>
      <Applications project={project} environment={environment} place={place} health={health} />
      {up && <Now place={place} up={up} />}
      <RunsOfTheDay place={place} up={up} none={none} />
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span className="rounded border px-1.5 text-xs">Plus tard</span>
        Métriques des applications (temps de réponse, mémoire).
      </p>
    </>
  );
}

/**
 * Each application of the project in the environment, a row each: how it answers, at which
 * address, and what its check says beyond that (what it serves, or why it does not answer).
 */
function Applications({
  project,
  environment,
  place,
  health,
}: {
  project: Project;
  environment: Environment;
  place: EnvironmentPlace;
  health: ReturnType<typeof useEnvironmentHealth>;
}) {
  return (
    <Panel title="Applications" icon={Server}>
      {project.applications.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">Le projet n'a aucune application.</p>
      ) : health.data ? (
        <>
          <StaleNotice query={health} why={UNVERIFIED} className="px-4 pt-3">
            {STALE_HEALTH}
          </StaleNotice>
          <p className="px-4 pt-3 text-xs text-muted-foreground">
            Vérifiées <Time value={health.data.checkedAt} />.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b">
                <tr>
                  <th scope="col" className={HEAD}>
                    Application
                  </th>
                  {/* Under the name of each application where the panel is narrow. */}
                  <th scope="col" className={cn(HEAD, WIDE)}>
                    État
                  </th>
                  <th scope="col" className={cn(HEAD, WIDE)}>
                    Adresse
                  </th>
                  <th scope="col" className={HEAD}>
                    Détail
                  </th>
                </tr>
              </thead>
              <tbody className="[&>tr+tr]:border-t">
                {project.applications.map((application) => {
                  const deployment = environment.deployments.find(
                    (candidate) => candidate.applicationId === application.id,
                  );
                  const state = health.data!.applications.find(
                    (item) => item.applicationId === application.id,
                  );
                  const look = lookOf(deployment !== undefined, state, health.isError);
                  const Icon = application.type === "web" ? AppWindow : Server;
                  const address = deployment ? (
                    <code className="font-mono text-xs wrap-anywhere text-muted-foreground">
                      {deployment.url}
                    </code>
                  ) : (
                    <Link
                      {...environmentSettingsLink(place)}
                      hash={application.slug}
                      aria-label={`Ajouter l'adresse ${ofName(application.name)}`}
                      className={cn("hit-area whitespace-nowrap", sentenceLink)}
                    >
                      Ajouter son adresse
                    </Link>
                  );
                  return (
                    <tr key={application.id}>
                      <th scope="row" className={cn(CELL, "font-normal")}>
                        <span className="flex min-w-0 items-center gap-2">
                          <span aria-hidden className="relative flex shrink-0">
                            <Icon className={cn("size-4", look.tone)} />
                            <StateDisc disc={look.disc} />
                          </span>
                          {/* Cut in its own box: the target of the link stays whole. */}
                          <Link
                            {...applicationLink(place, application.slug)}
                            title={application.name}
                            className={cn("hit-area flex min-w-0", textLink)}
                          >
                            <span className="truncate">{application.name}</span>
                          </Link>
                        </span>
                        <span className="mt-1 flex flex-col gap-0.5 pl-6 @2xl:hidden">
                          <span>{look.short}</span>
                          <span>{address}</span>
                        </span>
                      </th>
                      <td className={cn(CELL, WIDE, "whitespace-nowrap")}>{look.short}</td>
                      <td className={cn(CELL, WIDE)}>{address}</td>
                      <td className={cn(CELL, "min-w-48 text-muted-foreground")}>
                        {deployment &&
                          !health.isError &&
                          state &&
                          (state.state !== "up" ? (
                            <>
                              {PROBLEM[state.state]}
                              {state.message && (
                                <span className="block text-xs wrap-anywhere">{state.message}</span>
                              )}
                            </>
                          ) : application.type === "web" ? (
                            state.http ? (
                              `HTTP ${state.http.status}`
                            ) : null
                          ) : state.revision === null ? null : (
                            `Révision ${state.revision} de l'API d'administration`
                          ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : health.isError ? (
        <div className="p-4">
          <LoadError onRetry={health.refetch}>{UNVERIFIED}.</LoadError>
        </div>
      ) : (
        <div className="p-4">
          <Loading>Vérification de l'environnement…</Loading>
        </div>
      )}
    </Panel>
  );
}

/** The cells of a table of the page, as the rows of the console sit. */
const CELL = "px-4 py-2 text-left align-baseline";
const HEAD = "px-4 py-2 text-left text-xs font-medium text-muted-foreground";
/** A column shown where the panel has room for it. */
const WIDE = "hidden @2xl:table-cell";

/** What the runs wait for now: not finished, late, and when the last one failed. */
function Now({ place, up }: { place: EnvironmentPlace; up: UpState }) {
  const unfinished = UNFINISHED.reduce((sum, status) => sum + (up.runs[status] ?? 0), 0);
  // Several statuses are a filter of revision 3 alone: an older project opens on all its runs.
  const filters = up.revision >= 3;
  const late = up.overdue?.runs ?? null;
  return (
    <Panel title="En ce moment" icon={Activity}>
      <dl className="grid grid-cols-1 gap-4 p-4 text-sm @md:grid-cols-3">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Pas finis</dt>
          <dd className="font-mono text-xl font-semibold tabular-nums">
            {unfinished === 0 ? (
              <span className="text-muted-foreground">0</span>
            ) : (
              <Link
                {...runsLink(place, filters ? { status: UNFINISHED } : {})}
                aria-label={`${countOf(unfinished, "run")} pas ${unfinished > 1 ? "finis" : "fini"}`}
                className={cn("hit-area", textLink)}
              >
                {formatCount(unfinished)}
              </Link>
            )}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">En retard</dt>
          <dd className="font-mono text-xl font-semibold tabular-nums">
            {late === null ? (
              <span
                className="text-muted-foreground"
                title="Inconnu : le projet ne compte pas ses runs en retard"
              >
                —
              </span>
            ) : late === 0 ? (
              <span className="text-muted-foreground">0</span>
            ) : (
              <Link
                {...workflowsLink(place, { show: "late" })}
                aria-label={`${countOf(late, "run")} en retard`}
                className={cn("hit-area", textLink, "text-status-waiting")}
              >
                {formatCount(late)}
              </Link>
            )}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">Dernier échec</dt>
          <dd className="text-base">
            {up.lastFailedAt ? (
              <Time value={up.lastFailedAt} />
            ) : (
              <span className="text-muted-foreground">Aucun</span>
            )}
          </dd>
        </div>
      </dl>
    </Panel>
  );
}

/** The runs of the last 24 hours, by the hour, read once for both panels that show them. */
function useDay(place: EnvironmentPlace, enabled: boolean) {
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const now = useNow();
  const from = windowStart("24h", now, timeZone);
  const day = useReadEnvironmentRunStats(
    place.projectId,
    place.environmentId,
    { from, bucket: PERIODS["24h"].bucket },
    { query: { ...statsQuery, enabled, placeholderData: keepPreviousData } },
  );
  return { day, from };
}

/**
 * « Runs par heure, 24 h » and « Échecs par workflow, 24 h », from one read of the statistics
 * (revision 8); in their place, why the environment does not give them.
 */
function RunsOfTheDay({
  place,
  up,
  none,
}: {
  place: EnvironmentPlace;
  up: UpState | undefined;
  none: boolean;
}) {
  const counted = up !== undefined && up.revision >= STATS_REVISION;
  const { day, from } = useDay(place, counted);
  const unavailable = none ? (
    <p className="p-4 text-sm text-muted-foreground">
      Aucune API déployée : pas de runs à compter.
    </p>
  ) : !up ? (
    <p className="p-4 text-sm text-muted-foreground">
      Aucune API ne répond : les runs ne se lisent pas.
    </p>
  ) : !counted ? (
    <NotCounted revision={up.revision} className="p-4" />
  ) : null;
  return (
    <>
      <Panel title="Runs par heure, 24 h" icon={ChartColumn}>
        {unavailable ?? (
          <>
            <StaleNotice query={day} className="px-4 pt-3">
              Les runs n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
            </StaleNotice>
            <PanelQuery query={day} loading="Lecture des runs…" ghost={NO_RUN_STATS}>
              {(data) => <LaunchesChart data={data} period="24h" />}
            </PanelQuery>
          </>
        )}
      </Panel>
      <Panel title="Échecs par workflow, 24 h" icon={CircleX}>
        {unavailable ?? (
          <PanelQuery query={day} loading="Lecture des échecs…" ghost={NO_RUN_STATS}>
            {(data) => <FailuresByWorkflow place={place} data={data} from={data.from ?? from} />}
          </PanelQuery>
        )}
      </Panel>
    </>
  );
}

/**
 * Each workflow that ran in the last 24 hours: its runs, its failures and their share of the runs
 * that ended, the most failed first; a failure count leads to those runs. Counted by when the
 * runs started, as the list of the runs filters them.
 */
function FailuresByWorkflow({
  place,
  data,
  from,
}: {
  place: EnvironmentPlace;
  data: AdminRunStats;
  /** The start of the window the runs were counted in. */
  from: string;
}) {
  const sum = (values: number[]) => values.reduce((total, n) => total + n, 0);
  const rows = data.workflows
    .map((workflow) => {
      const completed = sum(workflow.completed);
      const failed = sum(workflow.failed);
      const cancelled = sum(workflow.cancelled);
      const launched = completed + failed + cancelled + sum(workflow.unfinished);
      return { slug: workflow.slug, launched, failed, ended: completed + failed + cancelled };
    })
    .filter((row) => row.launched > 0)
    .toSorted((a, b) => b.failed - a.failed || b.launched - a.launched);
  if (rows.length === 0) {
    return <p className="p-4 text-sm text-muted-foreground">Aucun run lancé en 24 h.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b">
          <tr>
            <th scope="col" className={HEAD}>
              Workflow
            </th>
            <th scope="col" className={cn(HEAD, "text-right")}>
              Lancés
            </th>
            <th scope="col" className={cn(HEAD, "text-right")}>
              Échoués
            </th>
            <th scope="col" className={cn(HEAD, "text-right")}>
              Taux d'échec
            </th>
          </tr>
        </thead>
        <tbody className="[&>tr+tr]:border-t">
          {rows.map((row) => (
            <tr key={row.slug}>
              <th
                scope="row"
                className={cn(CELL, "font-mono text-[0.8rem] font-normal whitespace-nowrap")}
              >
                {row.slug}
              </th>
              <td className={cn(CELL, "text-right tabular-nums")}>{formatCount(row.launched)}</td>
              <td className={cn(CELL, "text-right tabular-nums")}>
                {row.failed === 0 ? (
                  <span className="text-muted-foreground">0</span>
                ) : (
                  <Link
                    {...runsLink(place, { workflow: row.slug, status: "failed", since: from })}
                    aria-label={`${countOf(row.failed, "échec")} de ${row.slug} en 24 h`}
                    className={cn("hit-area", textLink, "font-medium text-status-failed")}
                  >
                    {formatCount(row.failed)}
                  </Link>
                )}
              </td>
              <td className={cn(CELL, "text-right tabular-nums")}>
                {/* Of the runs that ended: one still running has not failed yet. */}
                {row.ended === 0 ? "—" : percents.format(row.failed / row.ended)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
