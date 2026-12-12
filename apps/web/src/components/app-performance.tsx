import { keepPreviousData } from "@tanstack/react-query";
import { Cpu, Gauge, type LucideIcon, MemoryStick, Waypoints } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { useReadApplicationMetrics } from "#src/api/generated/api";
import type { AdminMetrics } from "#src/api/generated/api.schemas";
import { bucketAxes, useBucketLabels } from "#src/components/charts/buckets";
import { baseOption, Chart, type ChartOption, useChartTheme } from "#src/components/charts/chart";
import { Sparkline } from "#src/components/charts/sparkline";
import { StaleNotice } from "#src/components/load-state";
import { Key } from "#src/components/overview/run-charts";
import { Panel, PanelQuery } from "#src/components/panel";
import { Time } from "#src/components/time";
import { Segmented } from "#src/components/ui/segmented";
import { countOf, formatCount, formatMs, shortId } from "#src/lib/format";
import type { EnvironmentPlace } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { cn } from "#src/lib/utils";

/** The revision of the admin API that measures the app and keeps the end of its log (ADR 0027). */
export const MEASURES_REVISION = 9;

/** The windows an app measures itself over, with their words. */
export const MEASURE_WINDOWS = {
  "1h": { label: "1 h", words: "la dernière heure", bucket: "minute", column: "Par minute" },
  "24h": { label: "24 h", words: "les dernières 24 h", bucket: "heure", column: "Par heure" },
} as const;
export type MeasureWindow = keyof typeof MEASURE_WINDOWS;

const tenths = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const megabytes = (value: number) => `${tenths.format(value)} Mo`;
const share = (value: number) => `${tenths.format(value)} %`;
const delay = (value: number) => `${tenths.format(value)} ms`;

/** Whether an API of this revision measures itself and keeps the end of its log. */
export const measures = (revision: number | null | undefined) =>
  revision !== null && revision !== undefined && revision >= MEASURES_REVISION;

/** The window of the measures, as a choice of two. */
export function WindowChoice({
  value,
  onChange,
}: {
  value: MeasureWindow;
  onChange: (value: MeasureWindow) => void;
}) {
  return (
    <Segmented
      label="Période des mesures"
      size="sm"
      value={value}
      options={(Object.keys(MEASURE_WINDOWS) as MeasureWindow[]).map((window) => ({
        value: window,
        label: MEASURE_WINDOWS[window].label,
      }))}
      onChange={onChange}
    />
  );
}

/** Why an API answering gives no measures or no log: it serves an older revision. */
export function NotMeasured({
  name,
  revision,
  what,
}: {
  name: string;
  revision: number | null;
  what: "ses mesures" | "ses journaux";
}) {
  return (
    <p className="text-sm text-muted-foreground">
      {name} ne donne pas {what} : elle sert la révision {revision ?? "?"} de l'API
      d'administration. Régénérez le projet pour la révision {MEASURES_REVISION}.
    </p>
  );
}

/**
 * The tab « Performances » of the page of an API: its measures, over the window it picks. Its
 * heading is for a screen reader: the tab says it.
 */
export function PerformanceTab({
  place,
  name,
  applicationId,
  revision,
}: {
  place: EnvironmentPlace;
  name: string;
  applicationId: string;
  revision: number | null;
}) {
  const [span, setSpan] = useState<MeasureWindow>("1h");
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="sr-only">
        Performances
      </h2>
      {measures(revision) ? (
        <>
          <div className="flex justify-end">
            <WindowChoice value={span} onChange={setSpan} />
          </div>
          <Performance place={place} applicationId={applicationId} span={span} />
        </>
      ) : (
        <NotMeasured name={name} revision={revision} what="ses mesures" />
      )}
    </section>
  );
}

/**
 * What an API measures of itself (revision 9): its memory, its processor and its event loop, then
 * its routes, over the last hour or day. Read again at the pace of the environment: the measures
 * are in the memory of the app, a read costs it nothing. Keyed by the API in its parent: the
 * measures of the previous API are not kept while the next one is read.
 */
export function Performance({
  place,
  applicationId,
  span,
}: {
  place: EnvironmentPlace;
  applicationId: string;
  span: MeasureWindow;
}) {
  const metrics = useReadApplicationMetrics(
    place.projectId,
    place.environmentId,
    applicationId,
    { window: span },
    { query: { ...environmentQuery, placeholderData: keepPreviousData } },
  );
  return (
    <div className="flex flex-col gap-4">
      <StaleNotice query={metrics}>
        Les mesures n'ont pas pu être relues : elles sont montrées telles qu'elles étaient.
      </StaleNotice>
      <PanelQuery query={metrics} loading="Lecture des mesures…" ghost={NO_METRICS}>
        {(data) => <Measures data={data} />}
      </PanelQuery>
    </div>
  );
}

const NO_METRICS: AdminMetrics = {
  instance: { id: "" },
  now: "2026-01-01T00:00:00.000Z",
  startedAt: "2026-01-01T00:00:00.000Z",
  window: "1h",
  bucket: "1m",
  buckets: [],
  from: "2026-01-01T00:00:00.000Z",
  durationBounds: [],
  process: {
    rss: [],
    heapUsed: [],
    cpu: [],
    eventLoopP50: [],
    eventLoopP99: [],
    current: { rss: 0, heapUsed: 0, cpu: 0, eventLoopP50: 0, eventLoopP99: 0 },
  },
  routes: [],
  unmatched: [],
};

function Measures({ data }: { data: AdminMetrics }) {
  const labels = useBucketLabels(data);
  const { process } = data;
  const percents = useMemo(
    () => process.cpu.map((value) => (value === null ? null : value * 100)),
    [process.cpu],
  );
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-muted-foreground">
        Instance <code className="font-mono">{shortId(data.instance.id)}</code>, démarrée{" "}
        <Time value={data.startedAt} />. Les mesures sont gardées en mémoire par l'API : elles
        repartent de zéro à chaque démarrage.
      </p>
      <div className="grid gap-4 lg:grid-cols-3">
        <ProcessPanel
          title="Mémoire"
          icon={MemoryStick}
          labels={labels}
          format={megabytes}
          lines={[
            { name: "Totale (RSS)", values: process.rss, now: process.current.rss },
            { name: "Tas JavaScript", values: process.heapUsed, now: process.current.heapUsed },
          ]}
        />
        <ProcessPanel
          title="Processeur"
          icon={Cpu}
          labels={labels}
          format={share}
          lines={[{ name: "D'un cœur", values: percents, now: process.current.cpu * 100 }]}
        />
        <ProcessPanel
          title="Boucle d'événements"
          icon={Gauge}
          labels={labels}
          format={delay}
          lines={[
            {
              name: "Retard médian",
              values: process.eventLoopP50,
              now: process.current.eventLoopP50,
            },
            { name: "p99", values: process.eventLoopP99, now: process.current.eventLoopP99 },
          ]}
        />
      </div>
      <Panel level={3} title="Routes" icon={Waypoints}>
        <Routes data={data} />
      </Panel>
    </div>
  );
}

/** The lines of a chart of the process, each its dash: told apart without their colour. */
const DASHES = [
  { dash: "solid", opacity: 1 },
  { dash: "dashed", opacity: 0.7 },
] as const;

/**
 * One measure of the process over the window, a line per value, on one axis: memory, processor
 * and event loop each have their own chart, never two scales on one. Its legend says each value
 * now, which the last bucket only nears.
 */
function ProcessPanel({
  title,
  icon,
  labels,
  format,
  lines,
}: {
  title: string;
  icon: LucideIcon;
  labels: string[];
  format: (value: number) => string;
  lines: { name: string; values: (number | null)[]; now: number }[];
}) {
  const theme = useChartTheme();
  const option = useMemo<ChartOption>(
    () => ({
      ...baseOption(theme),
      ...bucketAxes(theme, labels, (value) => format(value)),
      tooltip: {
        ...(baseOption(theme).tooltip as object),
        trigger: "axis",
        axisPointer: { type: "line", lineStyle: { color: theme.border } },
        formatter: (points: { dataIndex: number }[]) => {
          const index = points[0]?.dataIndex ?? 0;
          const values = lines.flatMap(({ name, values }) => {
            const value = values[index];
            return value === null || value === undefined ? [] : [`${name} ${format(value)}`];
          });
          return [`<b>${labels[index]}</b>`, ...(values.length > 0 ? values : ["pas mesuré"])].join(
            " · ",
          );
        },
      },
      series: lines.map(({ name, values }, index) => {
        const { dash, opacity } = DASHES[index] ?? DASHES[0];
        return {
          type: "line",
          name,
          // A point between two gaps gets a dot: a line needs two points to be seen.
          data: values.map((value, at) =>
            value !== null && (values[at - 1] ?? null) === null && (values[at + 1] ?? null) === null
              ? { value, symbolSize: 5 }
              : value,
          ),
          // A minute before the app started is a gap, not a fall to zero.
          connectNulls: false,
          showSymbol: true,
          showAllSymbol: true,
          symbolSize: 0,
          lineStyle: { color: theme.foreground, opacity, width: 2, type: dash },
          itemStyle: { color: theme.foreground, opacity },
          emphasis: { disabled: true },
        };
      }),
    }),
    [theme, labels, lines, format],
  );
  const said = lines.map(({ name, now }) => `${name} ${format(now)}`).join(", ");
  return (
    <Panel level={3} title={title} icon={icon}>
      <div className="flex flex-col gap-2 p-4">
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {lines.map(({ name, now }, index) => (
            <Key key={name} color={theme.foreground} dash={(DASHES[index] ?? DASHES[0]).dash}>
              {name}
              <span className="text-foreground tabular-nums">{format(now)}</span>
            </Key>
          ))}
        </ul>
        <Chart option={option} label={`${title}, maintenant : ${said}.`} className="h-36" />
      </div>
    </Panel>
  );
}

/** The cells of a table of the panel, as the rows of the console sit. */
const CELL = "px-4 py-2 text-left align-baseline";
const HEAD = "px-4 py-2 text-left text-xs font-medium text-muted-foreground";
/** A column left out where the panel is narrow. */
const WIDE = "hidden @2xl:table-cell";
/** The course of the requests, left out where the panel is narrower still. */
const CURVE = "hidden @xl:table-cell";

const sum = (values: number[]) => values.reduce((total, n) => total + n, 0);

/**
 * Each route of the API as its code declares it, the busiest first: its requests with their
 * course over the window, its errors, its durations. The requests that matched no route after.
 */
function Routes({ data }: { data: AdminMetrics }) {
  const { words, bucket, column } = MEASURE_WINDOWS[data.window];
  const rows = data.routes.map((route) => ({
    ...route,
    total: sum(route.requests),
    client: sum(route.clientErrors),
    server: sum(route.serverErrors),
  }));
  // One scale for the whole table: a quiet route does not rise as high as the busiest.
  const top = Math.max(0, ...data.routes.flatMap((route) => route.requests));
  const unmatched = sum(data.unmatched);
  return (
    <>
      {rows.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">Aucune requête sur {words}.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b">
              <tr>
                <th scope="col" className={HEAD}>
                  Route
                </th>
                <th scope="col" className={cn(HEAD, "text-right")}>
                  Requêtes
                </th>
                <th scope="col" className={cn(HEAD, CURVE)}>
                  {column}
                </th>
                <th scope="col" className={cn(HEAD, "text-right")}>
                  <abbr title="Erreurs du client : requête refusée">4xx</abbr>
                </th>
                <th scope="col" className={cn(HEAD, "text-right")}>
                  <abbr title="Erreurs du serveur">5xx</abbr>
                </th>
                <th scope="col" className={cn(HEAD, WIDE, "text-right")}>
                  p50
                </th>
                <th scope="col" className={cn(HEAD, "text-right")}>
                  p95
                </th>
                <th scope="col" className={cn(HEAD, WIDE, "text-right")}>
                  p99
                </th>
              </tr>
            </thead>
            <tbody className="[&>tr+tr]:border-t">
              {rows.map((row) => {
                const peak = Math.max(0, ...row.requests);
                return (
                  <tr key={`${row.method} ${row.route}`}>
                    <th
                      scope="row"
                      className={cn(CELL, "font-mono text-[0.8rem] font-normal wrap-break-word")}
                    >
                      <span className="text-muted-foreground">{row.method}</span> {row.route}
                    </th>
                    <td className={cn(CELL, "text-right tabular-nums")}>
                      {formatCount(row.total)}
                    </td>
                    <td className={cn(CELL, CURVE, "py-1 align-middle")}>
                      <Sparkline
                        values={row.requests}
                        max={top}
                        tone="neutral"
                        label={`${countOf(row.total, "requête")} sur ${words}, au plus ${formatCount(peak)} en une ${bucket}`}
                      />
                    </td>
                    <td className={cn(CELL, "text-right tabular-nums")}>
                      {row.client === 0 ? (
                        <span className="text-muted-foreground">0</span>
                      ) : (
                        formatCount(row.client)
                      )}
                    </td>
                    <td className={cn(CELL, "text-right tabular-nums")}>
                      {row.server === 0 ? (
                        <span className="text-muted-foreground">0</span>
                      ) : (
                        <span className="font-medium text-status-failed">
                          {formatCount(row.server)}
                        </span>
                      )}
                    </td>
                    {(["p50", "p95", "p99"] as const).map((key) => (
                      <td
                        key={key}
                        className={cn(
                          CELL,
                          key !== "p95" && WIDE,
                          "text-right whitespace-nowrap tabular-nums",
                        )}
                      >
                        {row.durations[key] === null ? "—" : formatMs(row.durations[key])}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {unmatched > 0 && (
        <p className="border-t px-4 py-3 text-sm text-muted-foreground">
          {countOf(unmatched, "requête")} sur {words} à une adresse qu'aucune route ne sert.
        </p>
      )}
    </>
  );
}
