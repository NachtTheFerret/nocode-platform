import { Check, Circle, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { readElementIndex, useListJobs, useReadElementIndex } from "#src/api/generated/api";
import type { Job, JobStepsItemName } from "#src/api/generated/api.schemas";
import { running } from "#src/components/checks-status";
import { Button } from "#src/components/ui/button";
import { withoutAnsi } from "#src/lib/ansi";
import { useApplicationsRead } from "#src/lib/applications-read";
import { formatMs } from "#src/lib/format";
import { saidText } from "#src/lib/said";
import { duration } from "#src/lib/time";
import { cn } from "#src/lib/utils";

export type StepState = "waiting" | "running" | "done" | "failed" | "skipped";

/** A step of the first start: what it does, where it is, and how long it took or takes. */
export type StartStep = { label: string; state: StepState; detail?: string; duration?: string };

/** How many of the last lines of a running step the journal shows (mockup V3-projet-nouveau). */
const JOURNAL_LINES = 4;

/** The last lines a step wrote that hold something. */
export function lastLines(output: string, count = JOURNAL_LINES) {
  return withoutAnsi(output)
    .split(/\r?\n|\r/)
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-count);
}

/**
 * What the creation did and does, step by step: the project, its repository, then what the
 * execution server does with it, the last lines of the running step under them.
 */
export function FirstStart({
  name,
  steps,
  journal,
  note,
  children,
}: {
  name: string;
  steps: StartStep[];
  journal?: string[];
  note?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation(["projects", "common"]);
  const id = useId();
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <div className="flex flex-col gap-0.5">
        <h2 id={`${id}-title`} className="text-base font-semibold">
          {t("firstStart.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("firstStart.creating", { name })}</p>
      </div>
      <ol className="flex flex-col gap-2">
        {steps.map(({ label, state, detail, duration: took }) => (
          <li
            key={label}
            className={cn(
              "flex items-start gap-2 text-sm",
              (state === "waiting" || state === "skipped") && "text-muted-foreground",
            )}
          >
            {state === "done" ? (
              <Check aria-hidden className="text-status-success mt-0.5 size-4 shrink-0" />
            ) : state === "running" ? (
              <LoaderCircle
                aria-hidden
                className="mt-0.5 size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none"
              />
            ) : state === "failed" ? (
              <X aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
            ) : (
              <Circle aria-hidden className="mt-0.5 size-4 shrink-0" />
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span>
                {t("common:labelled", { label: t(`firstStart.states.${state}`), text: label })}
              </span>
              {detail !== undefined && (
                <span className="text-xs text-muted-foreground">{detail}</span>
              )}
            </span>
            {took !== undefined && (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{took}</span>
            )}
          </li>
        ))}
      </ol>
      {journal !== undefined && journal.length > 0 && (
        <figure aria-labelledby={`${id}-journal`} className="flex flex-col gap-1">
          <figcaption id={`${id}-journal`} className="text-xs font-medium text-muted-foreground">
            {t("firstStart.journal", { lines: JOURNAL_LINES })}
          </figcaption>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 p-2 font-mono text-xs">
            {journal.join("\n")}
          </pre>
        </figure>
      )}
      {children}
      {note !== undefined && <p className="text-sm text-muted-foreground">{note}</p>}
    </section>
  );
}

/** Where a few steps of a job are, as one step of the first start. */
type Stage = { state: StepState; duration?: string; output: string };

function stageOf(job: Job, names: JobStepsItemName[], now: number): Stage {
  const steps = job.steps.filter((step) => names.includes(step.name));
  const failed = steps.find((step) => step.status === "failed");
  const current = steps.find((step) => step.status === "running");
  const state: StepState = failed
    ? "failed"
    : steps.every((step) => step.status === "passed")
      ? "done"
      : steps.some((step) => step.status === "skipped")
        ? "skipped"
        : current || steps.some((step) => step.status === "passed")
          ? "running"
          : "waiting";
  const from = steps[0]?.startedAt ?? null;
  const to = failed ? failed.endedAt : state === "done" ? (steps.at(-1)?.endedAt ?? null) : null;
  return {
    state,
    ...(from !== null && (state === "running" || state === "done" || state === "failed")
      ? { duration: duration(from, to, now) }
      : {}),
    output: (failed ?? current ?? steps.at(-1))?.output ?? "",
  };
}

/**
 * The time, moved on every second while `ticking`: the duration of a running step counts up
 * between two reads of its job, which re-render nothing when the job did not change.
 */
function useSeconds(ticking: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/**
 * The element index of a branch once `enabled`, and how long its read took: timed from the
 * request, in the cache the editor reads it from.
 */
function useTimedIndex(projectId: string, branch: string, enabled: boolean) {
  const [from, setFrom] = useState<number>();
  const index = useReadElementIndex(
    projectId,
    { branch },
    {
      query: {
        enabled,
        retry: false,
        queryFn: ({ signal }) => {
          setFrom(Date.now());
          return readElementIndex(projectId, { branch }, { signal });
        },
      },
    },
  );
  const at = index.data ? index.dataUpdatedAt : index.isError ? index.errorUpdatedAt : undefined;
  return {
    index,
    took: from !== undefined && at !== undefined ? formatMs(at - from) : undefined,
  };
}

/** Calls `open` once `when` holds, once: StrictMode runs the effect twice. */
function useOpenWhen(when: boolean, open: () => void) {
  const opened = useRef(false);
  useEffect(() => {
    if (when && !opened.current) {
      opened.current = true;
      open();
    }
  }, [when, open]);
}

/**
 * The first start of a new monorepo once its repository is made: the job the API started with
 * it (the install, then the first migration, committed), followed until it ends, then the first
 * read of its elements; the editor opens at the end. A job that fails stops it there.
 */
export function FollowInstall({
  projectId,
  branch,
  name,
  done,
  onOpen,
}: {
  projectId: string;
  branch: string;
  name: string;
  /** What the page did itself: the project, then its repository. */
  done: StartStep[];
  onOpen: () => void;
}) {
  const { t } = useTranslation(["projects", "common"]);
  const installing = t("firstStart.install");
  const migrating = t("firstStart.migration");
  const readingElements = t("firstStart.read");
  const jobs = useListJobs(
    projectId,
    { branch, kind: "migrations" },
    { query: { refetchInterval: (query) => (running(query.state.data?.jobs[0]) ? 1000 : false) } },
  );
  const job = jobs.data?.jobs[0];
  const lost = jobs.data === undefined && jobs.isError;
  // Listed with none: the API could not start it, and logged why; nothing to follow.
  const reading = jobs.data !== undefined && (job === undefined || job.status === "passed");
  const { index, took } = useTimedIndex(projectId, branch, reading);
  const stopped = lost || job?.status === "failed";
  const now = useSeconds(running(job));
  useOpenWhen(!stopped && (index.data !== undefined || index.isError), onOpen);

  const followed: StartStep[] = [];
  let journal: string[] = [];
  if (lost) {
    followed.push(
      { label: installing, state: "failed", detail: t("firstStart.lost") },
      { label: migrating, state: "skipped" },
    );
  } else if (jobs.data === undefined) {
    followed.push({ label: installing, state: "running" }, { label: migrating, state: "waiting" });
  } else if (job !== undefined) {
    const install = stageOf(job, ["checkout", "install"], now);
    const migration = stageOf(job, ["generate", "commit"], now);
    followed.push(
      job.status === "queued"
        ? { label: installing, state: "running", detail: t("firstStart.queued") }
        : { label: installing, state: install.state, duration: install.duration },
      { label: migrating, state: migration.state, duration: migration.duration },
    );
    const shown = [install, migration].find(
      (stage) => stage.state === "running" || stage.state === "failed",
    );
    journal = shown ? lastLines(shown.output) : [];
  }
  followed.push(
    stopped
      ? { label: readingElements, state: "skipped" }
      : !reading
        ? { label: readingElements, state: "waiting" }
        : index.data
          ? { label: readingElements, state: "done", duration: took }
          : index.isError
            ? {
                label: readingElements,
                state: "failed",
                detail: t("firstStart.readLater"),
                duration: took,
              }
            : { label: readingElements, state: "running" },
  );

  return (
    <FirstStart
      name={name}
      steps={[...done, ...followed]}
      journal={journal}
      note={stopped ? undefined : t("firstStart.opensAtEnd")}
    >
      {stopped && (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-destructive">
            {lost ? t("firstStart.lostAll") : t("firstStart.stopped")}
          </p>
          <Button onClick={onOpen}>{t("common:actions.openEditor")}</Button>
        </div>
      )}
    </FirstStart>
  );
}

/** « support.git »: the last part of the address of a repository. */
function repositoryName(url: string) {
  try {
    return new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? url;
  } catch {
    return url;
  }
}

/** How many problems of the index the first start names: the others are in the editor. */
const PROBLEMS_SHOWN = 5;

/**
 * The first start of a repository that exists, once linked: its elements and its folders
 * `apps/*` read, then what the tool found there, and the editor opened by the viewer.
 */
export function FollowLink({
  projectId,
  branch,
  name,
  url,
  done,
  onOpen,
}: {
  projectId: string;
  branch: string;
  name: string;
  url: string;
  done: StartStep[];
  onOpen: () => void;
}) {
  const { t } = useTranslation(["projects", "common"]);
  const id = useId();
  const { index, took } = useTimedIndex(projectId, branch, true);
  const applications = useApplicationsRead(projectId);
  const indexed = index.data !== undefined || index.isError;
  const listed = applications.data !== undefined || applications.isError;
  const readingElements = t("firstStart.read");
  const read: StartStep = !(indexed && listed)
    ? { label: readingElements, state: "running" }
    : index.data
      ? { label: readingElements, state: "done", duration: took }
      : { label: readingElements, state: "failed", duration: took };

  const elements = index.data?.elements ?? [];
  const count = (kind: string) => elements.filter((element) => element.kind === kind).length;
  const apps = applications.data?.problem === null ? applications.data : undefined;
  const found = (apps?.applications ?? []).filter((app) => app.missingSince === null);
  const problems = index.data?.problems ?? [];

  return (
    <FirstStart name={name} steps={[...done, read]}>
      {indexed && listed && (
        <section
          aria-labelledby={`${id}-found`}
          className="flex flex-col gap-2 rounded-lg border p-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id={`${id}-found`} className="text-sm font-semibold">
              {t("firstStart.found")}
            </h3>
            <span className="font-mono text-xs text-muted-foreground">{repositoryName(url)}</span>
          </div>
          {(apps !== undefined || index.data !== undefined) && (
            <p className="text-sm">
              {[
                ...(apps ? [t("common:counts.application", { count: found.length })] : []),
                ...(index.data
                  ? [
                      t("common:counts.workflow", { count: count("workflow") }),
                      t("common:counts.event", { count: count("event") }),
                      t("common:counts.table", { count: count("table") }),
                      t("common:counts.function", { count: count("function") }),
                    ]
                  : []),
              ].join(" · ")}
            </p>
          )}
          {apps ? (
            <p className="text-sm text-muted-foreground">
              {found.length === 0 ? (
                t("firstStart.noApplication")
              ) : (
                <Trans
                  t={t}
                  i18nKey="firstStart.applications"
                  components={{
                    list: (
                      <>
                        {found.map((app, at) => (
                          <span key={app.id}>
                            {at > 0 && ", "}
                            <code className="font-mono text-foreground">{app.slug}</code>
                          </span>
                        ))}
                      </>
                    ),
                  }}
                />
              )}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">{t("firstStart.foldersLater")}</p>
          )}
          {apps && apps.unrecognised.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {t("firstStart.ignored", {
                list: apps.unrecognised
                  .map(
                    ({ folder, reason }) =>
                      `${folder} (${t(`projects:applications.reasonInList.${reason}`)})`,
                  )
                  .join(", "),
              })}
            </p>
          )}
          {!index.data && (
            <p className="text-sm text-muted-foreground">{t("firstStart.elementsLater")}</p>
          )}
          {problems.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {problems.slice(0, PROBLEMS_SHOWN).map((problem) => (
                <li
                  key={`${problem.path}:${problem.at?.line ?? 0}:${problem.code}`}
                  className="flex items-start gap-2 text-sm"
                >
                  <TriangleAlert
                    aria-hidden
                    className={cn(
                      "mt-0.5 size-4 shrink-0",
                      problem.severity === "error" ? "text-destructive" : "text-status-waiting",
                    )}
                  />
                  <span className="flex min-w-0 flex-col">
                    <span>
                      {t("common:labelled", {
                        label:
                          problem.severity === "error"
                            ? t("common:words.error")
                            : t("common:words.warning"),
                        text: saidText(problem),
                      })}
                    </span>
                    <code className="truncate font-mono text-xs text-muted-foreground">
                      {problem.path}
                    </code>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {problems.length > PROBLEMS_SHOWN && (
            <p className="text-sm text-muted-foreground">
              {t("firstStart.moreProblems", { count: problems.length - PROBLEMS_SHOWN })}
            </p>
          )}
          {index.data?.truncated && (
            <p className="text-sm text-muted-foreground">{t("firstStart.truncated")}</p>
          )}
          <Button className="self-end" onClick={onOpen}>
            {t("common:actions.openEditor")}
          </Button>
        </section>
      )}
    </FirstStart>
  );
}
