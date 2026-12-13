import { keepPreviousData } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useReadApplicationLogs } from "#src/api/generated/api";
import type { AdminLogs, ReadApplicationLogsLevel } from "#src/api/generated/api.schemas";
import { measures, NotMeasured } from "#src/components/app-performance";
import { StaleNotice } from "#src/components/load-state";
import { PanelQuery } from "#src/components/panel";
import { LiveToggle } from "#src/components/runs/live-toggle";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { textLink } from "#src/components/ui/text-link";
import { countOf, formatCount, shortId } from "#src/lib/format";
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
const LEVELS: { value: ReadApplicationLogsLevel | ""; label: string }[] = [
  { value: "", label: "Tous" },
  { value: "debug", label: "debug et plus" },
  { value: "info", label: "info et plus" },
  { value: "warn", label: "warn et plus" },
  { value: "error", label: "error et plus" },
  { value: "fatal", label: "fatal" },
];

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
const clocks = {
  local: new Intl.DateTimeFormat("fr", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  }),
  utc: new Intl.DateTimeFormat("fr", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
    timeZone: "UTC",
  }),
};

/** The size the API keeps, in megabytes as it counts them. */
const MEGABYTE = 1_048_576;
const megabytes = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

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
          Niveau
        </label>
        <Select
          id={levelId}
          value={level}
          onChange={(event) => setLevel(event.target.value as ReadApplicationLogsLevel | "")}
          className="h-7 text-sm"
        >
          {LEVELS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <Input
          type="search"
          aria-label="Chercher dans les lignes"
          placeholder="Chercher dans les lignes"
          maxLength={200}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          className="h-7 w-56 text-sm"
        />
        {traceId && (
          <Filter label={`Requête ${shortId(traceId)}`} onRemove={() => setTraceId(undefined)} />
        )}
        {runId && <Filter label={`Run ${shortId(runId)}`} onRemove={() => setRunId(undefined)} />}
        <span className="ml-auto">
          <LiveToggle reading={pace > 0} />
        </span>
      </div>
      <StaleNotice query={logs} className="px-4 pt-3">
        Le journal n'a pas pu être relu : il est montré tel qu'il était.
      </StaleNotice>
      <PanelQuery query={logs} loading="Lecture du journal…" ghost={NO_LOGS}>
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
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-primary/50 bg-primary/10 py-0.5 pr-0.5 pl-2 font-mono text-xs">
      {label}
      <IconButton label={`Retirer le filtre ${label}`} onClick={onRemove}>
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
  const timeZone = usePreference((preferences) => preferences.timeZone);
  // The newest first, as the runs are listed.
  const lines = data.lines.toReversed();
  return (
    <>
      {lines.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          {filtered ? "Aucune ligne ne répond aux filtres." : "Aucune ligne écrite."}
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-y">
              <tr>
                <th scope="col" className={HEAD}>
                  Heure
                </th>
                <th scope="col" className={HEAD}>
                  Niveau
                </th>
                <th scope="col" className={HEAD}>
                  Message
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
                          {clocks[timeZone === "utc" ? "utc" : "local"].format(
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
                        <summary className="cursor-pointer wrap-anywhere">
                          {line.message ?? line.text}
                          {request !== undefined && (
                            <span className="ml-2 font-mono text-xs text-muted-foreground">
                              {request}
                            </span>
                          )}
                          {line.truncated && (
                            <span className="ml-2 text-xs text-muted-foreground">(coupée)</span>
                          )}
                        </summary>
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
                              title="Les lignes de cette requête seulement"
                            >
                              Requête {shortId(line.traceId)}
                            </button>
                          )}
                          {line.runId !== null && (
                            <>
                              <Link
                                {...runLink({ ...place, runId: line.runId })}
                                className={cn("hit-area", textLink)}
                              >
                                Run {shortId(line.runId)}
                              </Link>
                              <button
                                type="button"
                                onClick={() => onRun(line.runId!)}
                                className={cn("hit-area", textLink)}
                                aria-label={`Les lignes du run ${shortId(line.runId)} seulement`}
                              >
                                ses lignes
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
        {lines.length === 0
          ? null
          : `${countOf(lines.length, "ligne")}, les plus récentes${filtered ? " qui répondent aux filtres" : ""}. `}
        L'API garde en mémoire ses dernières lignes, jusqu'à {formatCount(data.limits.lines)} ou{" "}
        {megabytes.format(data.limits.bytes / MEGABYTE)} Mo
        {data.first > 1 && " : les plus anciennes n'y sont plus"}. Son hébergeur garde toute sa
        sortie.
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
}: {
  place: EnvironmentPlace;
  name: string;
  applicationId: string;
  revision: number | null;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="sr-only">
        Journaux
      </h2>
      {measures(revision) ? (
        <div className="@container min-w-0 overflow-hidden rounded-xl border bg-card">
          <Logs place={place} applicationId={applicationId} />
        </div>
      ) : (
        <NotMeasured name={name} revision={revision} what="ses journaux" />
      )}
    </section>
  );
}
