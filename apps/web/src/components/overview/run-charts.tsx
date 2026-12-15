import { keepPreviousData } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChartColumn, CircleX, Timer, Turtle } from "lucide-react";
import { type ReactNode, useId, useMemo, useState } from "react";

import {
  useListEnvironmentWorkflows,
  useReadEnvironmentDurationStats,
  useReadEnvironmentErrorStats,
  useReadEnvironmentRunStats,
  useReadEnvironmentStepStats,
} from "#src/api/generated/api";
import type {
  AdminDurationStats,
  AdminErrorStats,
  AdminRunStats,
  AdminStepStats,
} from "#src/api/generated/api.schemas";
import { bucketAxes, useBucketLabels } from "#src/components/charts/buckets";
import { baseOption, Chart, type ChartOption, useChartTheme } from "#src/components/charts/chart";
import { Sparkline } from "#src/components/charts/sparkline";
import { StaleNotice } from "#src/components/load-state";
import type { UpState } from "#src/components/overview/tiles";
import { Panel, PanelQuery } from "#src/components/panel";
import { Time } from "#src/components/time";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { sentenceLink } from "#src/components/ui/text-link";
import { countOf, formatCount, formatMs } from "#src/lib/format";
import { hiddenAmong, useHiddenStats } from "#src/lib/hidden-stats";
import { type EnvironmentPlace, runsLink } from "#src/lib/links";
import { environmentQuery, statsQuery } from "#src/lib/polling";
import { usePreference } from "#src/lib/preferences";
import { PERIODS, STAT_PERIODS, type StatPeriod, sumPerBucket, windowStart } from "#src/lib/stats";
import { useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** The revision of the admin API that counts the runs over a window (ADR 0026). */
export const STATS_REVISION = 8;

/** The rows of a ranking: the slowest steps, the groups of errors. */
const ROWS = 10;

/** The statuses of the bars, in the order they stack from the axis, with their words. */
const LAUNCHES = [
  { key: "completed", one: "terminé", many: "terminés", color: "completed" },
  { key: "failed", one: "échoué", many: "échoués", color: "failed" },
  { key: "cancelled", one: "annulé", many: "annulés", color: "cancelled" },
  { key: "unfinished", one: "en cours", many: "en cours", color: "running" },
] as const;

/** The lines of the durations, each its dash: told apart without their colour. */
const PERCENTILES = [
  { key: "p50", opacity: 1, dash: "solid" },
  { key: "p95", opacity: 0.7, dash: "dashed" },
  { key: "p99", opacity: 0.45, dash: "dotted" },
] as const;

/**
 * The charts of an environment (F-graphiques): its launches, its durations, its slowest steps and
 * its errors, over a period the viewer picks, for every workflow or one. A project that does not
 * count its runs over a window yet says what it serves.
 */
export function RunCharts({ ids, up }: { ids: EnvironmentPlace; up: UpState }) {
  const [period, setPeriod] = useState<StatPeriod>("24h");
  const [workflow, setWorkflow] = useState("");
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const now = useNow();
  const from = windowStart(period, now, timeZone);
  const counted = up.revision >= STATS_REVISION;
  const workflows = useListEnvironmentWorkflows(ids.projectId, ids.environmentId, {
    query: { ...environmentQuery, enabled: counted },
  });
  const select = useId();
  // « tous » leaves out the workflows hidden from the statistics (ADR 0022): the others are
  // named, the project counting only those it is given. One chosen is shown, hidden or not.
  const hidden = useHiddenStats(ids.projectId);
  const known = workflows.data?.workflows.map((each) => each.slug);
  const left = workflow === "" && hidden && known ? hiddenAmong(known, hidden) : [];
  const shown = known?.filter((slug) => !left.includes(slug)) ?? [];
  // Read once what is hidden is known and, when something is, the workflows to name in its place: a
  // list of them that fails counts them all.
  const ready =
    hidden !== undefined && (hidden.size === 0 || known !== undefined || workflows.isError);
  const scope: StatWindow = {
    ids,
    period,
    from,
    params: {
      from,
      bucket: PERIODS[period].bucket,
      ...(workflow !== "" ? { workflow } : left.length > 0 ? { workflow: shown.join(",") } : {}),
    },
    enabled: counted && ready && (left.length === 0 || shown.length > 0),
  };

  return (
    <section aria-labelledby="charts" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 id="charts" className="text-base font-semibold">
          Graphiques
        </h2>
        {counted && (
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              label="Période"
              size="sm"
              value={period}
              options={STAT_PERIODS.map((value) => ({ value, label: PERIODS[value].label }))}
              onChange={setPeriod}
            />
            <label htmlFor={select} className="text-sm text-muted-foreground">
              Workflow
            </label>
            <Select
              id={select}
              value={workflow}
              onChange={(event) => setWorkflow(event.target.value)}
              className="h-7 text-sm"
            >
              <option value="">tous</option>
              {(workflows.data?.workflows ?? []).map((each) => (
                <option key={each.slug} value={each.slug}>
                  {each.slug}
                </option>
              ))}
              {/* Chosen, then gone from the list: still said, until another is chosen. */}
              {workflow !== "" &&
                workflows.data?.workflows.some((each) => each.slug === workflow) !== true && (
                  <option value={workflow}>{workflow}</option>
                )}
            </Select>
          </div>
        )}
      </div>
      {counted && left.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {shown.length === 0
            ? "Tous ses workflows sont masqués des statistiques."
            : `Sans ${left.join(", ")}, ${left.length > 1 ? "masqués" : "masqué"} des statistiques.`}
        </p>
      )}
      {counted && left.length > 0 && shown.length === 0 ? null : counted ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Launches scope={scope} className="lg:col-span-2" />
          <Durations scope={scope} />
          <SlowSteps scope={scope} />
          <Errors scope={scope} className="lg:col-span-2" />
        </div>
      ) : (
        <NotCounted revision={up.revision} />
      )}
    </section>
  );
}

/** What a project before revision 8 says in place of its charts: the revision it serves. */
export function NotCounted({ revision, className }: { revision: number; className?: string }) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      Le projet ne compte pas ses runs dans le temps : il sert la révision {revision} de l'API
      d'administration. Régénérez-le pour la révision {STATS_REVISION}.
    </p>
  );
}

/** What every chart of the section reads: the same window, for the same workflows. */
interface StatWindow {
  ids: EnvironmentPlace;
  period: StatPeriod;
  from: string;
  params: { from: string; bucket: (typeof PERIODS)[StatPeriod]["bucket"]; workflow?: string };
  enabled: boolean;
}

/**
 * The options of a read of the statistics: at their pace, and the bars of the last window kept
 * while the next one is read (a new period, a new hour), not a panel that empties.
 */
function options(enabled: boolean) {
  return { query: { ...statsQuery, enabled, placeholderData: keepPreviousData } };
}

/** A swatch and its words, as a legend writes them. */
export function Key({
  color,
  dash,
  children,
}: {
  color: string;
  dash?: string;
  children: ReactNode;
}) {
  return (
    <li className="flex items-center gap-1.5">
      {dash ? (
        <svg aria-hidden viewBox="0 0 16 4" className="h-1 w-4 shrink-0 overflow-visible">
          <line
            x1="0"
            y1="2"
            x2="16"
            y2="2"
            stroke={color}
            strokeWidth="2"
            strokeDasharray={dash === "dashed" ? "4 2" : dash === "dotted" ? "1 2" : undefined}
          />
        </svg>
      ) : (
        <span aria-hidden className="size-2.5 shrink-0 rounded-xs" style={{ background: color }} />
      )}
      {children}
    </li>
  );
}

/** « Aucun run lancé sur les dernières 24 h. », as tall as the chart it stands for. */
function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="flex h-48 items-center justify-center px-4 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

export const NO_RUN_STATS: AdminRunStats = {
  from: "2026-01-01T00:00:00.000Z",
  to: "2026-01-01T00:00:00.000Z",
  bucket: "1h",
  buckets: [],
  workflows: [],
};

/** « Lancements »: the runs started in each bucket, stacked by how they ended so far. */
function Launches({ scope, className }: { scope: StatWindow; className?: string }) {
  const stats = useReadEnvironmentRunStats(
    scope.ids.projectId,
    scope.ids.environmentId,
    scope.params,
    options(scope.enabled),
  );
  return (
    <Panel level={3} title="Lancements" icon={ChartColumn} className={className}>
      <StaleNotice query={stats} className="px-4 pt-3">
        Les lancements n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
      </StaleNotice>
      <PanelQuery query={stats} loading="Lecture des lancements…" ghost={NO_RUN_STATS}>
        {(data) => <LaunchesChart data={data} period={scope.period} />}
      </PanelQuery>
    </Panel>
  );
}

/** The launches of a window, with their totals: on the dashboard and on the Monitoring page. */
export function LaunchesChart({ data, period }: { data: AdminRunStats; period: StatPeriod }) {
  const theme = useChartTheme();
  const labels = useBucketLabels(data);
  const length = data.buckets.length;
  const series = useMemo(
    () =>
      LAUNCHES.map((status) => ({
        ...status,
        values: sumPerBucket(
          data.workflows.map((workflow) => workflow[status.key]),
          length,
        ),
      })),
    [data, length],
  );
  const totals = series.map((status) => status.values.reduce((sum, n) => sum + n, 0));
  const total = totals.reduce((sum, n) => sum + n, 0);
  const option = useMemo<ChartOption>(
    () => ({
      ...baseOption(theme),
      ...bucketAxes(theme, labels, formatCount),
      tooltip: {
        ...(baseOption(theme).tooltip as object),
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: theme.border, opacity: 0.35 } },
        formatter: (points: { dataIndex: number }[]) => {
          const index = points[0]?.dataIndex ?? 0;
          const launched = series.reduce((sum, status) => sum + (status.values[index] ?? 0), 0);
          return [
            `<b>${labels[index]}</b>`,
            countOf(launched, "lancé", "lancés"),
            ...series.flatMap((status) => {
              const n = status.values[index] ?? 0;
              return n === 0 ? [] : [`${formatCount(n)} ${n > 1 ? status.many : status.one}`];
            }),
          ].join(" · ");
        },
      },
      series: series.map((status) => ({
        type: "bar",
        name: status.key,
        stack: "launches",
        data: status.values,
        barMaxWidth: 24,
        itemStyle: { color: theme[status.color], borderColor: theme.card, borderWidth: 1 },
        emphasis: { disabled: true },
      })),
    }),
    [theme, labels, series],
  );
  if (total === 0) {
    return <Empty>Aucun run lancé sur {PERIODS[period].words}.</Empty>;
  }
  const launched = sumPerBucket(
    series.map((status) => status.values),
    length,
  );
  const busiest = labels[launched.indexOf(Math.max(...launched))];
  const summary = `Lancements sur ${PERIODS[period].words} : ${countOf(total, "run")}, dont ${series
    .flatMap((status, index) =>
      totals[index] === 0
        ? []
        : [`${formatCount(totals[index]!)} ${totals[index]! > 1 ? status.many : status.one}`],
    )
    .join(", ")}. Le plus de lancements : ${busiest}.`;
  return (
    <div className="flex flex-col gap-2 p-4">
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {series.map((status, index) =>
          status.key === "cancelled" && totals[index] === 0 ? null : (
            <Key key={status.key} color={theme[status.color]}>
              <span>
                {status.key === "unfinished" ? "En cours ou en attente" : capital(status.many)}
              </span>
              <span className="text-foreground tabular-nums">{formatCount(totals[index]!)}</span>
            </Key>
          ),
        )}
      </ul>
      <Chart option={option} label={summary} />
    </div>
  );
}

function capital(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

const NO_DURATION_STATS: AdminDurationStats = {
  ...NO_RUN_STATS,
  runs: [],
  total: { p50: [], p95: [], p99: [] },
  active: { p50: [], p95: [], p99: [] },
  overall: {
    runs: 1,
    total: { p50: 1000, p95: 1000, p99: 1000 },
    active: { p50: 1000, p95: 1000, p99: 1000 },
  },
};

/** « Durée »: how long the runs started in each bucket lasted, active or in all. */
function Durations({ scope }: { scope: StatWindow }) {
  const stats = useReadEnvironmentDurationStats(
    scope.ids.projectId,
    scope.ids.environmentId,
    scope.params,
    options(scope.enabled),
  );
  const [kind, setKind] = useState<"active" | "total">("active");
  return (
    <Panel level={3} title="Durée" icon={Timer}>
      <StaleNotice query={stats} className="px-4 pt-3">
        Les durées n'ont pas pu être relues : elles sont montrées telles qu'elles étaient.
      </StaleNotice>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3">
        <Segmented
          label="Durée comptée"
          size="sm"
          value={kind}
          options={[
            { value: "active", label: "Active" },
            { value: "total", label: "Totale" },
          ]}
          onChange={setKind}
        />
        <p className="text-xs text-muted-foreground">
          {kind === "active"
            ? "Active : sans les attentes ni les sommeils"
            : "Totale : du lancement à la fin du run"}
        </p>
      </div>
      <PanelQuery query={stats} loading="Lecture des durées…" ghost={NO_DURATION_STATS}>
        {(data) => <DurationsChart data={data} kind={kind} period={scope.period} />}
      </PanelQuery>
    </Panel>
  );
}

function DurationsChart({
  data,
  kind,
  period,
}: {
  data: AdminDurationStats;
  kind: "active" | "total";
  period: StatPeriod;
}) {
  const theme = useChartTheme();
  const labels = useBucketLabels(data);
  const overall = data.overall[kind];
  const option = useMemo<ChartOption>(
    () => ({
      ...baseOption(theme),
      ...bucketAxes(theme, labels, (ms) => formatMs(ms)),
      tooltip: {
        ...(baseOption(theme).tooltip as object),
        trigger: "axis",
        axisPointer: { type: "line", lineStyle: { color: theme.border } },
        formatter: (points: { dataIndex: number }[]) => {
          const index = points[0]?.dataIndex ?? 0;
          const runs = data.runs[index] ?? 0;
          return [
            `<b>${labels[index]}</b>`,
            runs === 0 ? "aucun run terminé" : countOf(runs, "run terminé", "runs terminés"),
            ...PERCENTILES.flatMap(({ key }) => {
              const ms = data[kind][key][index];
              return ms === null || ms === undefined ? [] : [`${key} ${formatMs(ms)}`];
            }),
          ].join(" · ");
        },
      },
      series: PERCENTILES.map(({ key, opacity, dash }) => ({
        type: "line",
        name: key,
        data: data[kind][key],
        // A bucket where no run ended is a gap, not a fall to zero; a point alone still shows.
        connectNulls: false,
        showSymbol: true,
        symbolSize: 6,
        lineStyle: { color: theme.foreground, opacity, width: 2, type: dash },
        itemStyle: { color: theme.foreground, opacity },
        emphasis: { disabled: true },
      })),
    }),
    [theme, labels, data, kind],
  );
  if (data.overall.runs === 0) {
    return <Empty>Aucun run terminé sur {PERIODS[period].words}.</Empty>;
  }
  const said = PERCENTILES.map(({ key }) => `${key} ${formatMs(overall[key] ?? 0)}`).join(", ");
  return (
    <div className="flex flex-col gap-2 p-4">
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {PERCENTILES.map(({ key, dash, opacity }) => (
          <Key key={key} color={theme.foreground} dash={dash}>
            <span style={{ opacity: Math.max(opacity, 0.7) }}>{key}</span>
            <span className="text-foreground tabular-nums">
              {overall[key] === null ? "—" : formatMs(overall[key])}
            </span>
          </Key>
        ))}
        <li className="tabular-nums">
          {countOf(data.overall.runs, "run terminé", "runs terminés")}
        </li>
      </ul>
      <Chart
        option={option}
        label={`Durée ${kind === "active" ? "active" : "totale"} des runs terminés sur ${PERIODS[period].words} : ${said}.`}
      />
    </div>
  );
}

const NO_STEP_STATS: AdminStepStats = {
  from: NO_RUN_STATS.from,
  to: NO_RUN_STATS.to,
  steps: Array.from({ length: 3 }, (_, index) => ({
    workflow: "workflow",
    step: `step-${index}`,
    count: 1,
    runs: 1,
    p50: 1000,
    p95: 1000,
    p99: 1000,
    max: 1000,
  })),
};

/** The cells of a ranking table, as the rows of the console sit. */
const CELL = "px-4 py-2 text-left align-baseline";
const HEAD = "px-4 py-2 text-left text-xs font-medium text-muted-foreground";

/** « Étapes les plus lentes »: the steps of the code by their 95th percentile. */
function SlowSteps({ scope }: { scope: StatWindow }) {
  const { bucket: _, ...params } = scope.params;
  const stats = useReadEnvironmentStepStats(
    scope.ids.projectId,
    scope.ids.environmentId,
    { ...params, limit: ROWS },
    options(scope.enabled),
  );
  return (
    <Panel level={3} title="Étapes les plus lentes" icon={Turtle}>
      <StaleNotice query={stats} className="px-4 pt-3">
        Les étapes n'ont pas pu être relues : elles sont montrées telles qu'elles étaient.
      </StaleNotice>
      <PanelQuery query={stats} loading="Lecture des étapes…" ghost={NO_STEP_STATS}>
        {(data) =>
          data.steps.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              Aucune étape de code n'a tourné sur {PERIODS[scope.period].words}.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b">
                  <tr>
                    <th scope="col" className={HEAD}>
                      Étape
                    </th>
                    <th scope="col" className={HEAD}>
                      Workflow
                    </th>
                    <th scope="col" className={cn(HEAD, "text-right")}>
                      p95
                    </th>
                    <th scope="col" className={cn(HEAD, "text-right")}>
                      Runs
                    </th>
                  </tr>
                </thead>
                <tbody className="[&>tr+tr]:border-t">
                  {data.steps.map((step) => (
                    <tr key={`${step.workflow} ${step.step}`}>
                      <th
                        scope="row"
                        className={cn(
                          CELL,
                          "font-mono text-[0.8rem] font-normal whitespace-nowrap",
                        )}
                      >
                        {step.step}
                      </th>
                      <td
                        className={cn(
                          CELL,
                          "font-mono text-[0.8rem] whitespace-nowrap text-muted-foreground",
                        )}
                      >
                        {step.workflow}
                      </td>
                      <td className={cn(CELL, "text-right tabular-nums")}>
                        {step.p95 === null ? "—" : formatMs(step.p95)}
                      </td>
                      <td className={cn(CELL, "text-right tabular-nums")}>
                        {formatCount(step.runs)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </PanelQuery>
    </Panel>
  );
}

const NO_ERROR_STATS: AdminErrorStats = {
  ...NO_RUN_STATS,
  failed: 3,
  groups: 3,
  errors: Array.from({ length: 3 }, (_, index) => ({
    workflow: "workflow",
    step: `step-${index}`,
    name: "Error",
    message: "message",
    runs: 1,
    first: NO_RUN_STATS.from,
    last: NO_RUN_STATS.from,
    series: [],
  })),
};

/** How the curve of a group of errors names its buckets, by their size. */
const PER_BUCKET = {
  "5m": { column: "Par 5 min", at: "à" },
  "1h": { column: "Par heure", at: "à" },
  "1d": { column: "Par jour", at: "le" },
} as const;

/** The sentence of a curve: its bucket with the most failures, « Par heure, le plus à 14 h : 5 ». */
function peakOf(
  series: number[],
  labels: string[],
  per: (typeof PER_BUCKET)[keyof typeof PER_BUCKET],
) {
  const max = Math.max(0, ...series);
  if (max === 0) {
    return `${per.column}, aucun échec`;
  }
  return `${per.column}, le plus ${per.at} ${labels[series.indexOf(max)]} : ${formatCount(max)}`;
}

/**
 * « Erreurs regroupées »: the failures of the window, by workflow, step and error, each with its
 * count, its curve over the buckets and its last failure (P5 A of the big test). From revision 8 it
 * takes the place of the last failed runs, which listed the same failure ten times.
 */
function Errors({ scope, className }: { scope: StatWindow; className?: string }) {
  const stats = useReadEnvironmentErrorStats(
    scope.ids.projectId,
    scope.ids.environmentId,
    { ...scope.params, limit: ROWS },
    options(scope.enabled),
  );
  const labels = useBucketLabels(stats.data);
  const per = PER_BUCKET[PERIODS[scope.period].bucket];
  // One scale for every curve of the table: the groups compare by their height.
  const top = Math.max(0, ...(stats.data?.errors.flatMap((error) => error.series) ?? []));
  return (
    <Panel level={3} title="Erreurs regroupées" icon={CircleX} className={className}>
      <StaleNotice query={stats} className="px-4 pt-3">
        Les erreurs n'ont pas pu être relues : elles sont montrées telles qu'elles étaient.
      </StaleNotice>
      <PanelQuery query={stats} loading="Lecture des erreurs…" ghost={NO_ERROR_STATS}>
        {(data) =>
          data.errors.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              Aucun run échoué sur {PERIODS[scope.period].words}.
            </p>
          ) : (
            <>
              <p className="px-4 pt-3 text-xs text-muted-foreground">
                {countOf(data.failed, "run échoué", "runs échoués")} en{" "}
                {countOf(data.groups, "groupe")}
                {data.groups > data.errors.length &&
                  ` : les ${formatCount(data.errors.length)} plus nombreux`}
                .
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b">
                    <tr>
                      <th scope="col" className={HEAD}>
                        Message
                      </th>
                      <th scope="col" className={HEAD}>
                        Workflow
                      </th>
                      <th scope="col" className={HEAD}>
                        Étape
                      </th>
                      <th scope="col" className={cn(HEAD, "text-right")}>
                        Nombre
                      </th>
                      <th scope="col" className={HEAD}>
                        {per.column}
                      </th>
                      <th scope="col" className={HEAD}>
                        Dernière
                      </th>
                      <th scope="col" className={HEAD}>
                        <span className="sr-only">Runs</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="[&>tr+tr]:border-t">
                    {data.errors.map((error) => (
                      <tr key={`${error.workflow} ${error.step} ${error.name} ${error.message}`}>
                        <th
                          scope="row"
                          className={cn(CELL, "max-w-80 truncate font-normal")}
                          title={`${error.name} : ${error.message}`}
                        >
                          {error.message}
                        </th>
                        <td
                          className={cn(
                            CELL,
                            "font-mono text-[0.8rem] whitespace-nowrap text-muted-foreground",
                          )}
                        >
                          {error.workflow}
                        </td>
                        <td
                          className={cn(
                            CELL,
                            "font-mono text-[0.8rem] whitespace-nowrap text-muted-foreground",
                          )}
                        >
                          {error.step ?? "—"}
                        </td>
                        <td className={cn(CELL, "text-right tabular-nums")}>
                          {formatCount(error.runs)}
                        </td>
                        <td className={cn(CELL, "py-1 align-middle")}>
                          <Sparkline
                            values={error.series}
                            max={top}
                            label={peakOf(error.series, labels, per)}
                          />
                        </td>
                        <td className={cn(CELL, "text-muted-foreground")}>
                          <Time value={error.last} />
                        </td>
                        <td className={cn(CELL, "whitespace-nowrap")}>
                          <Link
                            {...runsLink(scope.ids, {
                              workflow: error.workflow,
                              status: "failed",
                              since: scope.from,
                              ...(error.step === null ? {} : { step: error.step }),
                              error: error.message,
                            })}
                            className={cn("hit-area text-sm", sentenceLink)}
                          >
                            Voir ces runs
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )
        }
      </PanelQuery>
    </Panel>
  );
}
