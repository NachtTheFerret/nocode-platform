import { servesAdmin } from "@repo/schemas";
import { Link } from "@tanstack/react-router";
import { Activity, AppWindow, ChartColumn, CircleX, ScrollText, Server } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { AdminRunStats, Environment, Project } from "#src/api/generated/api.schemas";
import { Logs } from "#src/components/app-logs";
import {
  type MeasureWindow,
  measures,
  NotMeasured,
  Performance,
  WindowChoice,
} from "#src/components/app-performance";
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
import { Select } from "#src/components/ui/select";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { ACTIVE, activeFilter } from "#src/components/workflow-view";
import { i18n } from "#src/i18n/i18n";
import { awaitsTheTool } from "#src/lib/applications-read";
import { useRunsOfTheDay } from "#src/lib/day-stats";
import { staleHealth, unverified, upOf } from "#src/lib/environment";
import { formatCount, perLanguage } from "#src/lib/format";
import { hiddenAmong, NONE_HIDDEN, statsWithout, useHiddenStats } from "#src/lib/hidden-stats";
import {
  applicationLink,
  type EnvironmentPlace,
  environmentSettingsLink,
  runsLink,
  workflowsLink,
} from "#src/lib/links";
import { PROBLEM } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** The statuses of a run not finished, as the overview counts them: a paused one is not finished. */
const UNFINISHED = ACTIVE;

const percents = perLanguage(
  (language) => new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 1 }),
);

/**
 * How an environment is doing (F-monitoring, one environment at a time, the one of the sidebar):
 * each of its applications in detail, what its runs wait for now, then its runs by the hour and
 * its failures by workflow over 24 hours, then what an API measures of itself and the end of its
 * log (ADR 0027). Nothing twice: the numbers of the last 24 hours are those of the charts.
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
      <RunsOfTheDay place={place} up={up} none={none} health={health} />
      <OfAnApi project={project} environment={environment} place={place} health={health} />
    </>
  );
}

/** How many processes of an app run, in words. */
function processes(count: number) {
  return count === 0
    ? i18n.t("monitoring:applications.noInstance")
    : i18n.t("monitoring:applications.instances", { count });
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
  const { t } = useTranslation(["monitoring", "common"]);
  return (
    <Panel title={t("common:nav.applications")} icon={Server}>
      {project.applications.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{t("applications.none")}</p>
      ) : health.data ? (
        <>
          <StaleNotice query={health} why={unverified()} className="px-4 pt-3">
            {staleHealth()}
          </StaleNotice>
          <p className="px-4 pt-3 text-xs text-muted-foreground">
            {t("applications.checked")} <Time value={health.data.checkedAt} />.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b">
                <tr>
                  <th scope="col" className={HEAD}>
                    {t("applications.application")}
                  </th>
                  {/* Under the name of each application where the panel is narrow. */}
                  <th scope="col" className={cn(HEAD, WIDE)}>
                    {t("common:fields.state")}
                  </th>
                  <th scope="col" className={cn(HEAD, WIDE)}>
                    {t("common:fields.address")}
                  </th>
                  <th scope="col" className={HEAD}>
                    {t("common:fields.detail")}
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
                  const awaited = awaitsTheTool(environment, application);
                  const address = deployment ? (
                    <code className="font-mono text-xs wrap-anywhere text-muted-foreground">
                      {deployment.url}
                    </code>
                  ) : awaited !== undefined ? (
                    <span className="text-muted-foreground">{awaited}</span>
                  ) : (
                    <Link
                      {...environmentSettingsLink(place)}
                      hash={application.slug}
                      aria-label={t("applications.addAddressOf", { name: application.name })}
                      className={cn("hit-area whitespace-nowrap", sentenceLink)}
                    >
                      {t("applications.addAddress")}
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
                          ) : !servesAdmin(application) ? (
                            state.http ? (
                              `HTTP ${state.http.status}`
                            ) : null
                          ) : state.revision === null ? null : (
                            <>
                              {t("applications.revision", { revision: state.revision })}
                              {/* The commit it runs, as git abbreviates it; whole on hover. */}
                              {state.commit !== undefined && (
                                <>
                                  {" · commit "}
                                  <code title={state.commit} className="font-mono">
                                    {state.commit.slice(0, 7)}
                                  </code>
                                </>
                              )}
                              {/* Revision 12: its processes seen within 30 s, as wf.instances says. */}
                              {state.instances !== undefined && ` · ${processes(state.instances)}`}
                            </>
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
          <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
        </div>
      ) : (
        <div className="p-4">
          <Loading>{t("common:checkingEnvironment")}</Loading>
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
  const { t } = useTranslation("monitoring");
  const unfinished = UNFINISHED.reduce((sum, status) => sum + (up.runs[status] ?? 0), 0);
  // Several statuses are a filter of revision 3 alone: an older project opens on all its runs.
  const filters = up.revision >= 3;
  const late = up.overdue?.runs ?? null;
  return (
    <Panel title={t("now.title")} icon={Activity}>
      <dl className="grid grid-cols-1 gap-4 p-4 text-sm @md:grid-cols-3">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{t("now.unfinished")}</dt>
          <dd className="font-mono text-xl font-semibold tabular-nums">
            {unfinished === 0 ? (
              <span className="text-muted-foreground">0</span>
            ) : (
              <Link
                {...runsLink(place, filters ? { status: activeFilter(up.revision) } : {})}
                aria-label={t("now.unfinishedRuns", { count: unfinished })}
                className={cn("hit-area", textLink)}
              >
                {formatCount(unfinished)}
              </Link>
            )}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{t("now.late")}</dt>
          <dd className="font-mono text-xl font-semibold tabular-nums">
            {late === null ? (
              <span className="text-muted-foreground" title={t("now.lateUnknown")}>
                —
              </span>
            ) : late === 0 ? (
              <span className="text-muted-foreground">0</span>
            ) : (
              <Link
                {...workflowsLink(place, { show: "late" })}
                aria-label={t("now.lateRuns", { count: late })}
                className={cn("hit-area", textLink, "text-status-waiting")}
              >
                {formatCount(late)}
              </Link>
            )}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{t("now.lastFailure")}</dt>
          <dd className="text-base">
            {up.lastFailedAt ? (
              <Time value={up.lastFailedAt} />
            ) : (
              <span className="text-muted-foreground">{t("now.noFailure")}</span>
            )}
          </dd>
        </div>
      </dl>
    </Panel>
  );
}

/**
 * « Runs par heure, 24 h » and « Échecs par workflow, 24 h », from one read of the statistics
 * (revision 8); in their place, why the environment does not give them.
 */
function RunsOfTheDay({
  place,
  up,
  none,
  health,
}: {
  place: EnvironmentPlace;
  up: UpState | undefined;
  none: boolean;
  health: ReturnType<typeof useEnvironmentHealth>;
}) {
  const { t } = useTranslation(["monitoring", "common"]);
  const counted = up !== undefined && up.revision >= STATS_REVISION;
  const { day, from } = useRunsOfTheDay(place, counted);
  // Its runs without those of the workflows hidden from the statistics (ADR 0022).
  const hidden = useHiddenStats(place.projectId) ?? NONE_HIDDEN;
  const left = day.data
    ? hiddenAmong(
        day.data.workflows.map((each) => each.slug),
        hidden,
      )
    : [];
  const unavailable = none ? (
    <p className="p-4 text-sm text-muted-foreground">{t("noApi.runs")}</p>
  ) : !up && health.isError ? (
    // Not checked now: the panel of the applications offers to check again.
    <p className="p-4 text-sm text-muted-foreground">{unverified()}.</p>
  ) : !up && health.data === undefined ? (
    <div className="p-4">
      <Loading>{t("common:checkingEnvironment")}</Loading>
    </div>
  ) : !up ? (
    <p className="p-4 text-sm text-muted-foreground">{t("down.runs")}</p>
  ) : !counted ? (
    <NotCounted revision={up.revision} className="p-4" />
  ) : null;
  return (
    <>
      <Panel title={t("runs.title")} icon={ChartColumn}>
        {unavailable ?? (
          <>
            <StaleNotice query={day} className="px-4 pt-3">
              {t("common:stale.runs")}
            </StaleNotice>
            <PanelQuery query={day} loading={t("common:loading.runs")} ghost={NO_RUN_STATS}>
              {(data) => (
                <>
                  {left.length > 0 && (
                    <p className="px-4 pt-3 text-xs text-muted-foreground">
                      {t("common:statsWithout", { count: left.length, names: left.join(", ") })}
                    </p>
                  )}
                  <LaunchesChart data={statsWithout(data, hidden)} period="24h" />
                </>
              )}
            </PanelQuery>
          </>
        )}
      </Panel>
      <Panel title={t("failures.title")} icon={CircleX}>
        {unavailable ?? (
          <>
            <StaleNotice query={day} className="px-4 pt-3">
              {t("failures.stale")}
            </StaleNotice>
            <PanelQuery query={day} loading={t("failures.loading")} ghost={NO_RUN_STATS}>
              {(data) => <FailuresByWorkflow place={place} data={data} from={data.from ?? from} />}
            </PanelQuery>
          </>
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
  const { t } = useTranslation(["monitoring", "common"]);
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
    return <p className="p-4 text-sm text-muted-foreground">{t("failures.noRun")}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b">
          <tr>
            <th scope="col" className={HEAD}>
              {t("common:words.workflow")}
            </th>
            <th scope="col" className={cn(HEAD, "text-right")}>
              {t("failures.launched")}
            </th>
            <th scope="col" className={cn(HEAD, "text-right")}>
              {t("failures.failed")}
            </th>
            <th scope="col" className={cn(HEAD, "text-right")}>
              {t("failures.rate")}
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
                    aria-label={t("failures.of", { count: row.failed, workflow: row.slug })}
                    className={cn("hit-area", textLink, "font-medium text-status-failed")}
                  >
                    {formatCount(row.failed)}
                  </Link>
                )}
              </td>
              <td className={cn(CELL, "text-right tabular-nums")}>
                {/* Of the runs that ended: one still running has not failed yet. */}
                {row.ended === 0 ? "—" : percents().format(row.failed / row.ended)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * « Performances » and « Journaux » of one API of the environment, the first deployed unless the
 * viewer picks another: both follow the same choice. In their place, why that API does not give
 * them: none deployed, not answering, or before revision 9.
 */
function OfAnApi({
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
  const { t } = useTranslation(["monitoring", "common"]);
  const apis = project.applications.filter(
    (application) =>
      servesAdmin(application) &&
      environment.deployments.some((deployment) => deployment.applicationId === application.id),
  );
  const [chosen, setChosen] = useState<string>();
  const [span, setSpan] = useState<MeasureWindow>("1h");
  const headingId = useId();
  const selectId = useId();
  const api = apis.find((application) => application.id === chosen) ?? apis[0];
  const state = api && health.data?.applications.find((item) => item.applicationId === api.id);
  const readable = (what: "measures" | "logs") =>
    state?.state === "up" &&
    measures(state.revision, state.features, what === "logs" ? "logs" : "metrics");

  /** Why the API gives no measures or no log, or undefined when it gives them. */
  const unavailable = (what: "measures" | "logs") =>
    !api ? (
      <p className="text-sm text-muted-foreground">{t(`noApi.${what}`)}</p>
    ) : !state ? (
      health.isError ? (
        <p className="text-sm text-muted-foreground">{unverified()}.</p>
      ) : (
        <Loading>{t("checkingApi")}</Loading>
      )
    ) : state.state !== "up" ? (
      <p className="text-sm text-muted-foreground">{t(`down.${what}`, { name: api.name })}</p>
    ) : !readable(what) ? (
      <NotMeasured name={api.name} revision={state.revision} what={what} />
    ) : undefined;

  const performance = unavailable("measures");
  const log = unavailable("logs");
  return (
    <>
      <section aria-labelledby={headingId} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <h2 id={headingId} className="text-base font-semibold">
            {t("performance.title")}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {apis.length > 1 && (
              <>
                <label htmlFor={selectId} className="text-sm text-muted-foreground">
                  {t("common:words.api")}
                </label>
                <Select
                  id={selectId}
                  value={api!.id}
                  onChange={(event) => setChosen(event.target.value)}
                  className="h-7 text-sm"
                >
                  {apis.map((application) => (
                    <option key={application.id} value={application.id}>
                      {application.name}
                    </option>
                  ))}
                </Select>
              </>
            )}
            {readable("measures") && <WindowChoice value={span} onChange={setSpan} />}
          </div>
        </div>
        {performance ?? (
          <Performance key={api!.id} place={place} applicationId={api!.id} span={span} />
        )}
      </section>
      <Panel
        title={apis.length > 1 ? t("logs.titleOf", { name: api!.name }) : t("logs.title")}
        icon={ScrollText}
      >
        {log ? (
          <div className="p-4">{log}</div>
        ) : (
          <Logs key={api!.id} place={place} applicationId={api!.id} />
        )}
      </Panel>
    </>
  );
}
