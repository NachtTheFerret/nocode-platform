import { keepPreviousData } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { useReadApplicationLogs } from "#src/api/generated/api";
import type { AdminLogs, ReadApplicationLogsLevel } from "#src/api/generated/api.schemas";
import { measures, NotMeasured } from "#src/components/app-performance";
import { StaleNotice } from "#src/components/load-state";
import { PanelQuery } from "#src/components/panel";
import { LiveToggle } from "#src/components/runs/live-toggle";
import { Summary } from "#src/components/ui/disclosure";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { textLink } from "#src/components/ui/text-link";
import { formatCount, formatTenths, perLanguage, shortId } from "#src/lib/format";
import { type EnvironmentPlace, runLink } from "#src/lib/links";
import { usePreference } from "#src/lib/preferences";
import { retryUnlessEnvironment } from "#src/lib/runs";
import { absolute } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** The lines shown: the last ones that the filters keep, of all those the API keeps. */
const SHOWN = 200;
/** The wait after a key before the search starts: one read for a word typed, not one a letter. */
const DEBOUNCE_MS = 300;

/** The levels of pino, as the filter offers them: each keeps its level and those above. */
const LEVELS = [
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
] as const satisfies ReadApplicationLogsLevel[];

/** The colour of a level, beside its name: an error stands out, a detail recedes. */
const LEVEL_TONE: Record<string, string> = {
  fatal: "text-status-failed",
  error: "text-status-failed",
  warn: "text-status-waiting",
  info: "text-foreground",
  debug: "text-muted-foreground",
  trace: "text-muted-foreground",
};

/** « 18:39:52.123 », the hour of a line, in the zone the viewer chose. */
const clocks = perLanguage((language) => ({
  local: new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  }),
  utc: new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
    timeZone: "UTC",
  }),
}));

/** The size the API keeps, in megabytes as it counts them. */
const MEGABYTE = 1_048_576;

/** The JSON of a line, laid out to be read; as it was written when it does not parse (cut). */
/**
 * What a line of the access log (pino-http) says of its request, to read it without opening the
 * line: « GET /orders · 200 · 4 ms ». Undefined for any other line.
 */
export function requestOf(text: string): string | undefined {
  let line: unknown;
  try {
    line = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof line !== "object" || line === null) return undefined;
  const { req, res, responseTime } = line as {
    req?: { method?: unknown; url?: unknown };
    res?: { statusCode?: unknown };
    responseTime?: unknown;
  };
  if (typeof req?.method !== "string" || typeof req.url !== "string") return undefined;
  return [
    `${req.method} ${req.url}`,
    typeof res?.statusCode === "number" ? String(res.statusCode) : undefined,
    typeof responseTime === "number" ? `${formatCount(responseTime)} ms` : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
}

function laidOut(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/**
 * The end of the log of an API (revision 9): its last lines, the newest first, read again at the
 * pace of the live mode; filtered by the API itself, by level, by words, by request (its trace)
 * or by run. A line opens on all it wrote. Keyed by the API in its parent: its filters are not
 * kept for another API.
 */
export function Logs({ place, applicationId }: { place: EnvironmentPlace; applicationId: string }) {
  const { t } = useTranslation("monitoring");
  const [level, setLevel] = useState<ReadApplicationLogsLevel | "">("");
  const [typed, setTyped] = useState("");
  const [words, setWords] = useState("");
  const [traceId, setTraceId] = useState<string>();
  const [runId, setRunId] = useState<string>();
  const pace = usePreference((preferences) => preferences.live);
  const levelId = useId();

  useEffect(() => {
    const timer = setTimeout(() => setWords(typed.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const logs = useReadApplicationLogs(
    place.projectId,
    place.environmentId,
    applicationId,
    {
      ...(level && { level }),
      ...(words && { q: words }),
      ...(traceId && { traceId }),
      ...(runId && { runId }),
      limit: SHOWN,
    },
    {
      query: {
        retry: retryUnlessEnvironment,
        placeholderData: keepPreviousData,
        refetchInterval: pace > 0 ? pace * 1000 : false,
      },
    },
  );
  const filtered = level !== "" || words !== "" || traceId !== undefined || runId !== undefined;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <label htmlFor={levelId} className="text-sm text-muted-foreground">
          {t("logs.level")}
        </label>
        <Select
          id={levelId}
          value={level}
          onChange={(event) => setLevel(event.target.value as ReadApplicationLogsLevel | "")}
          className="h-7 text-sm"
        >
          <option value="">{t("logs.levels.all")}</option>
          {LEVELS.map((each) => (
            <option key={each} value={each}>
              {t(`logs.levels.${each}`)}
            </option>
          ))}
        </Select>
        <Input
          type="search"
          aria-label={t("logs.search")}
          placeholder={t("logs.search")}
          maxLength={200}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          className="h-7 w-56 text-sm"
        />
        {traceId && (
          <Filter
            label={t("logs.request", { id: shortId(traceId) })}
            onRemove={() => setTraceId(undefined)}
          />
        )}
        {runId && (
          <Filter
            label={t("logs.run", { id: shortId(runId) })}
            onRemove={() => setRunId(undefined)}
          />
        )}
        <span className="ml-auto">
          <LiveToggle reading={pace > 0} />
        </span>
      </div>
      <StaleNotice query={logs} className="px-4 pt-3">
        {t("logs.stale")}
      </StaleNotice>
      <PanelQuery query={logs} loading={t("logs.loading")} ghost={NO_LOGS}>
        {(data) => (
          <Lines
            data={data}
            filtered={filtered}
            place={place}
            onTrace={setTraceId}
            onRun={setRunId}
          />
        )}
      </PanelQuery>
    </>
  );
}

/** A filter that a line set, said, with what removes it. */
function Filter({ label, onRemove }: { label: string; onRemove: () => void }) {
  const { t } = useTranslation("monitoring");
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-primary/50 bg-primary/10 py-0.5 pr-0.5 pl-2 font-mono text-xs">
      {label}
      <IconButton label={t("logs.removeFilter", { filter: label })} onClick={onRemove}>
        <X aria-hidden />
      </IconButton>
    </span>
  );
}

const NO_LOGS: AdminLogs = {
  instance: { id: "" },
  lines: Array.from({ length: 6 }, (_, index) => ({
    seq: index + 1,
    time: "2026-01-01T00:00:00.000Z",
    level: "info",
    message: "request completed",
    traceId: null,
    runId: null,
    text: "{}",
    truncated: false,
  })),
  first: 1,
  last: 6,
  limits: { lines: 2000, bytes: 1_000_000, line: 8192 },
};

const CELL = "px-4 py-1.5 text-left align-baseline";
const HEAD = "px-4 py-2 text-left text-xs font-medium text-muted-foreground";

function Lines({
  data,
  filtered,
  place,
  onTrace,
  onRun,
}: {
  data: AdminLogs;
  filtered: boolean;
  place: EnvironmentPlace;
  onTrace: (traceId: string) => void;
  onRun: (runId: string) => void;
}) {
  const { t } = useTranslation(["monitoring", "common"]);
  const timeZone = usePreference((preferences) => preferences.timeZone);
  // The newest first, as the runs are listed.
  const lines = data.lines.toReversed();
  return (
    <>
      {lines.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          {filtered ? t("logs.noMatch") : t("logs.empty")}
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-y">
              <tr>
                <th scope="col" className={HEAD}>
                  {t("logs.time")}
                </th>
                <th scope="col" className={HEAD}>
                  {t("logs.level")}
                </th>
                <th scope="col" className={HEAD}>
                  {t("logs.message")}
                </th>
              </tr>
            </thead>
            <tbody className="[&>tr+tr]:border-t">
              {lines.map((line) => {
                const request = requestOf(line.text);
                return (
                  <tr key={line.seq}>
                    <td className={cn(CELL, "font-mono text-xs whitespace-nowrap")}>
                      {line.time === null || Number.isNaN(Date.parse(line.time)) ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <time
                          dateTime={line.time}
                          title={absolute(line.time, timeZone, { milliseconds: true })}
                        >
                          {clocks()[timeZone === "utc" ? "utc" : "local"].format(
                            Date.parse(line.time),
                          )}
                        </time>
                      )}
                    </td>
                    <td
                      className={cn(
                        CELL,
                        "font-mono text-xs uppercase",
                        LEVEL_TONE[line.level ?? ""] ?? "text-muted-foreground",
                      )}
                    >
                      {line.level ?? "—"}
                    </td>
                    <td className={cn(CELL, "w-full min-w-64")}>
                      <details className="group">
                        <Summary className="rounded-sm">
                          <span className="min-w-0 wrap-anywhere">
                            {line.message ?? line.text}
                            {request !== undefined && (
                              <span className="ml-2 font-mono text-xs text-muted-foreground">
                                {request}
                              </span>
                            )}
                            {line.truncated && (
                              <span className="ml-2 text-xs text-muted-foreground">
                                {t("logs.truncated")}
                              </span>
                            )}
                          </span>
                        </Summary>
                        <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">
                          {laidOut(line.text)}
                        </pre>
                      </details>
                      {(line.traceId !== null || line.runId !== null) && (
                        <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                          {line.traceId !== null && (
                            <button
                              type="button"
                              onClick={() => onTrace(line.traceId!)}
                              className={cn("hit-area", textLink)}
                              title={t("logs.onlyRequest")}
                            >
                              {t("logs.request", { id: shortId(line.traceId) })}
                            </button>
                          )}
                          {line.runId !== null && (
                            <>
                              <Link
                                {...runLink({ ...place, runId: line.runId })}
                                className={cn("hit-area", textLink)}
                              >
                                {t("logs.run", { id: shortId(line.runId) })}
                              </Link>
                              <button
                                type="button"
                                onClick={() => onRun(line.runId!)}
                                className={cn("hit-area", textLink)}
                                aria-label={t("logs.onlyRun", { id: shortId(line.runId) })}
                              >
                                {t("logs.itsLines")}
                              </button>
                            </>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        {lines.length > 0 &&
          `${t(filtered ? "logs.shownFiltered" : "logs.shown", { count: lines.length })} `}
        {t(data.first > 1 ? "logs.keptSome" : "logs.kept", {
          lines: formatCount(data.limits.lines),
          size: t("common:units.megabytes", {
            value: formatTenths(data.limits.bytes / MEGABYTE),
          }),
        })}
      </p>
    </>
  );
}

/**
 * The tab « Journaux » of the page of an API: the end of its log, in a card as on the Monitoring
 * page. Its heading is for a screen reader: the tab says it.
 */
export function LogsTab({
  place,
  name,
  applicationId,
  revision,
  features,
}: {
  place: EnvironmentPlace;
  name: string;
  applicationId: string;
  revision: number | null;
  /** The features its meta lists, when the platform gives them. */
  features?: readonly string[] | undefined;
}) {
  const { t } = useTranslation("monitoring");
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="sr-only">
        {t("logs.title")}
      </h2>
      {measures(revision, features, "logs") ? (
        <div className="@container min-w-0 overflow-hidden rounded-xl border bg-card">
          <Logs place={place} applicationId={applicationId} />
        </div>
      ) : (
        <NotMeasured name={name} revision={revision} what="logs" />
      )}
    </section>
  );
}
