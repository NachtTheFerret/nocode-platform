import { Link } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";
import { useTranslation, Trans } from "react-i18next";

import type { AdminRun } from "#src/api/generated/api.schemas";
import { LongValue } from "#src/components/copy-button";
import { Time } from "#src/components/time";
import { textLink } from "#src/components/ui/text-link";
import { formatCount, shortId } from "#src/lib/format";
import { runLink, useEnvironmentSlugs } from "#src/lib/links";
import { usePreference } from "#src/lib/preferences";
import { roleOf, runStatus } from "#src/lib/runs";
import { absolute, describe, duration } from "#src/lib/time";

/**
 * A fact of the run. In a narrow card, a row: the label on the left, the value on the right. From
 * `@xl`, a cell of a grid, the label over the value. A value wraps, never cut: a touch screen has
 * no tooltip to read the rest with.
 */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4 @xl:block">
      {/* On one line, so that the values of a row of the grid line up. */}
      <dt className="shrink-0 text-xs text-muted-foreground @xl:truncate" title={label}>
        {label}
      </dt>
      <dd className="min-w-0 text-right font-mono text-xs @xl:mt-0.5 @xl:text-left">{children}</dd>
    </div>
  );
}

/** A date to the millisecond: when its column is narrow, the hour goes under the day. */
function Instant({ value }: { value: string | null }) {
  const timeZone = usePreference((preferences) => preferences.timeZone);
  if (value === null) {
    return <span className="text-muted-foreground">—</span>;
  }
  const text = absolute(value, timeZone, { milliseconds: true });
  const space = text.search(/\s(?=\d+:)/);
  return (
    // The tooltip of every date of the console: local, UTC and as the API wrote it.
    <time dateTime={value} title={describe(value, { dates: "absolute", timeZone }, 0).title}>
      {space < 0 ? (
        text
      ) : (
        <>
          <span className="whitespace-nowrap">{text.slice(0, space)}</span>{" "}
          <span className="whitespace-nowrap">{text.slice(space + 1)}</span>
        </>
      )}
    </time>
  );
}

/**
 * Another run of the environment, by its id cut to its ends: a relaunch made seconds after its run
 * starts with the same time in its UUIDv7. A link to its page where the page has an environment,
 * its id alone in the test mode of the editor.
 */
function OtherRun({ id }: { id: string }) {
  const slugs = useEnvironmentSlugs();
  const short = shortId(id);
  return slugs ? (
    <Link {...runLink({ ...slugs, runId: id })} title={id} className={textLink}>
      {short}
    </Link>
  ) : (
    <span title={id}>{short}</span>
  );
}

/** Everything the admin API says of the run, nothing left out. */
export function RunFacts({ run, now }: { run: AdminRun; now: number }) {
  const { t } = useTranslation("run");
  // The steps of the flow, as the chip « Étape » of the timeline counts them: an emission and a
  // compensation are rows of the journal, not steps. A run cut at 2,000 rows has at least these.
  // Counted once per read, not on each render.
  // Its sleeps and waits are not steps either, but a « 0 · 0 » beside a pause that ran read as
  // nothing done (test of 2026-12-13): they are counted after.
  // The attempts made before its retries are said apart: a retry deletes the step it starts again
  // (revision 16, test of 2026-12-13, J31).
  const { steps, attempts, sleeps, waits, before } = useMemo(() => {
    const flow = run.steps.filter((step) => roleOf(step) === "step");
    return {
      steps: flow.length,
      attempts: flow.reduce((sum, step) => sum + step.attempts, 0),
      sleeps: run.steps.filter((step) => roleOf(step) === "sleep").length,
      waits: run.steps.filter((step) => roleOf(step) === "wait").length,
      before: (run.retries ?? []).reduce(
        (sum, retry) => sum + retry.steps.reduce((tries, step) => tries + step.attempts, 0),
        0,
      ),
    };
  }, [run.steps, run.retries]);
  const retries = run.retries?.length ?? 0;
  const atLeast = (value: number) =>
    run.truncated ? t("facts.atLeast", { count: value }) : formatCount(value);
  const muted = (text: string) => <span className="text-muted-foreground">{text}</span>;
  return (
    <div className="@container rounded-lg border bg-card px-3 py-2.5">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 @xl:grid-cols-4 @xl:gap-y-3 @5xl:grid-cols-8">
        <Fact label={t("facts.started")}>
          <Instant value={run.createdAt} />
        </Fact>
        <Fact label={t("facts.finished")}>
          <Instant value={run.finishedAt} />
        </Fact>
        <Fact label={t("facts.total")}>
          <span title={t("facts.totalHint")}>{duration(run.createdAt, run.finishedAt, now)}</span>
        </Fact>
        <Fact label={t("facts.steps")}>
          {atLeast(steps)} · {atLeast(attempts)}
          {sleeps > 0 && muted(t("facts.sleeps", { count: sleeps }))}
          {waits > 0 && muted(t("facts.waits", { count: waits }))}
          {before > 0 &&
            muted(t(retries > 1 ? "facts.beforeRetries" : "facts.beforeRetry", { count: before }))}
        </Fact>
        <Fact label={t("facts.nextWake")}>
          <Time value={run.wakeAt} mayBeAhead className="whitespace-normal" />
        </Fact>
        <Fact label={t("facts.triggeredBy")}>
          {/* « Relancer avec la même entrée » made it: the run it comes from (revision 17, J38). */}
          {run.relaunchOf ? (
            <>
              <Trans
                t={t}
                i18nKey="facts.relaunchOf"
                components={{
                  muted: <span className="text-muted-foreground" />,
                  run: <OtherRun id={run.relaunchOf} />,
                }}
              />
            </>
          ) : run.trigger?.event ? (
            <span title={[run.trigger.event, run.trigger.occurrenceId].filter(Boolean).join(" · ")}>
              {run.trigger.event}
            </span>
          ) : run.trigger?.occurrenceId ? (
            <LongValue value={run.trigger.occurrenceId} label={t("facts.copyEmission")} />
          ) : (
            muted(t("facts.aCall"))
          )}
        </Fact>
        {run.turn?.behind && (
          <Fact label={t("facts.turn")}>
            <OtherRun id={run.turn.behind.id} />
            {muted(` · ${runStatus(run.turn.behind.status).label}`)}
          </Fact>
        )}
        {/* Before revision 17 the API does not say them: no fact rather than a false « aucune ». */}
        {run.relaunches && (
          <Fact label={t("facts.relaunches")}>
            {run.relaunches.length === 0
              ? muted(t("facts.none"))
              : run.relaunches.map((relaunch, index) => (
                  <span key={relaunch.id}>
                    {index > 0 && ", "}
                    <OtherRun id={relaunch.id} />
                    {muted(` · ${runStatus(relaunch.status).label}`)}
                  </span>
                ))}
          </Fact>
        )}
        <Fact label={t("facts.idempotencyKey")}>
          {/* A key, as long as its project made it: on its line, cut rather than widen the band. */}
          {run.idempotencyKey ? (
            <LongValue value={run.idempotencyKey} label={t("facts.copyIdempotencyKey")} />
          ) : (
            muted("—")
          )}
        </Fact>
        <Fact label={t("facts.worker")}>
          {run.leaseOwner ? (
            <>
              <LongValue value={run.leaseOwner} label={t("facts.copyWorker")} /> ·{" "}
              <Time value={run.leaseUntil} mayBeAhead className="whitespace-normal" />
            </>
          ) : (
            muted("—")
          )}
        </Fact>
      </dl>
    </div>
  );
}
