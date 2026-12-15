import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { useReadEnvironmentPlan } from "#src/api/generated/api";
import type { EnvironmentHealth } from "#src/api/generated/api.schemas";
import { useBucketLabels } from "#src/components/charts/buckets";
import { MiniBars } from "#src/components/charts/mini-bars";
import { STATS_REVISION } from "#src/components/overview/run-charts";
import { Time } from "#src/components/time";
import { activeFilter } from "#src/components/workflow-view";
import { useRunsOfTheDay } from "#src/lib/day-stats";
import { formatCount } from "#src/lib/format";
import { NONE_HIDDEN, useHiddenStats } from "#src/lib/hidden-stats";
import { type EnvironmentPlace, runsLink } from "#src/lib/links";
import { sumPerBucket } from "#src/lib/stats";
import { cn } from "#src/lib/utils";

/** What the workflows of an application did, as the project counted them. */
type Figures = NonNullable<EnvironmentHealth["applications"][number]["figures"]>;

/** The runs of an API over the last 24 hours, by the hour, from the workflows it describes. */
export type ApplicationDay = {
  workflows: string[];
  /** The statuses of the runs not finished, as the project filters them. */
  active: ReturnType<typeof activeFilter>;
  completed: number[];
  failed: number[];
  labels: string[];
};

/**
 * The runs of the last 24 hours of each API of an environment, by the hour (P6 A of the big test):
 * one read of the statistics of revision 8 for every workflow, summed by the workflows each API
 * describes in the plan.
 * `undefined` while either is read, `null` for a project that does not count by the hour.
 */
export function useApplicationDays(ids: EnvironmentPlace, health: EnvironmentHealth) {
  const environment = health.environment;
  const counted = environment.state === "up" && environment.revision >= STATS_REVISION;
  const { day: stats } = useRunsOfTheDay(ids, counted);
  const plan = useReadEnvironmentPlan(ids.projectId, ids.environmentId, {
    query: { enabled: counted, retry: false, staleTime: 60_000 },
  });
  const labels = useBucketLabels(stats.data);
  // Summed without the workflows hidden from the statistics (ADR 0022).
  const hidden = useHiddenStats(ids.projectId) ?? NONE_HIDDEN;
  return {
    counted,
    /** A read that failed, with nothing to show of it. */
    failed: (stats.isError && !stats.data) || (plan.isError && !plan.data),
    dayOf: (applicationId: string): ApplicationDay | undefined => {
      const workflows = plan.data?.applications
        .find((application) => application.applicationId === applicationId)
        ?.plan?.workflows.map((workflow) => workflow.slug);
      if (!stats.data || !workflows) {
        return undefined;
      }
      const mine = stats.data.workflows.filter(
        (workflow) => workflows.includes(workflow.slug) && !hidden.has(workflow.slug),
      );
      const length = stats.data.buckets.length;
      return {
        workflows,
        active: activeFilter(environment.state === "up" ? environment.revision : 0),
        completed: sumPerBucket(
          mine.map((workflow) => workflow.completed),
          length,
        ),
        failed: sumPerBucket(
          mine.map((workflow) => workflow.failed),
          length,
        ),
        labels,
      };
    },
  };
}

/**
 * What the workflows of an API did (P6 A of the big test): its runs of the last 24 hours by the
 * hour, finished then failed, then three counts, each a way to those runs: those not finished, those
 * started and those failed in 24 hours. When it last failed, under them.
 */
export function ApplicationRuns({
  ids,
  name,
  figures,
  day,
  failed,
}: {
  ids: EnvironmentPlace;
  name: string;
  figures: Figures | null;
  /** Its runs by the hour, `undefined` while they are read. */
  day: ApplicationDay | undefined;
  /** The runs by the hour could not be read. */
  failed: boolean;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const recent = figures?.recent ?? null;
  const workflow = day?.workflows.join(",");
  const done = day?.completed.reduce((sum, n) => sum + n, 0) ?? 0;
  const lost = day?.failed.reduce((sum, n) => sum + n, 0) ?? 0;
  return (
    <div className="flex flex-col gap-2">
      {/* The height of the bars from the start: nothing moves when they come. */}
      <div className="flex h-8 items-end">
        {day ? (
          <MiniBars
            completed={day.completed}
            failed={day.failed}
            buckets={day.labels}
            label={t("application.byHour", {
              name,
              completed: t("common:runCounts.completed", { count: done }),
              failed: t("common:runCounts.failed", { count: lost }),
            })}
          />
        ) : (
          failed && <p className="text-xs text-muted-foreground">{t("application.unread")}</p>
        )}
      </div>
      <ul aria-label={t("application.runs", { name })} className="flex flex-wrap gap-1.5">
        <Pill
          count={figures?.active ?? null}
          word="active"
          name={name}
          link={workflow && day && runsLink(ids, { workflow, status: day.active })}
        />
        <Pill
          count={recent?.runs ?? null}
          word="started"
          name={name}
          hours={recent?.hours}
          link={workflow && runsLink(ids, { workflow, since: `${recent?.hours ?? 24}h` })}
        />
        <Pill
          count={recent?.failed ?? null}
          word="failed"
          name={name}
          hours={recent?.hours}
          link={
            workflow &&
            runsLink(ids, { workflow, status: "failed", since: `${recent?.hours ?? 24}h` })
          }
          failure
        />
      </ul>
      {figures?.lastFailedAt && (
        <p className="text-xs text-muted-foreground">
          {t("application.lastFailure")} <Time value={figures.lastFailedAt} />
        </p>
      )}
    </div>
  );
}

/**
 * A count of an API's runs in a pill: a link to them above zero, once the workflows of the API are
 * known; a dash when the project does not count it.
 */
function Pill({
  count,
  word,
  name,
  hours = 24,
  link,
  failure = false,
}: {
  count: number | null;
  word: "active" | "started" | "failed";
  /** The application, and the hours the count covers: its link says them to a screen reader. */
  name: string;
  hours?: number;
  link: ReturnType<typeof runsLink> | undefined | "";
  failure?: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const pill = "inline-flex items-baseline gap-1 rounded-full border px-2.5 py-0.5 text-xs";
  const value = (
    <>
      <span
        className={cn(
          "font-mono font-semibold tabular-nums",
          failure && count !== null && count > 0 && "text-status-failed",
        )}
      >
        {count === null ? "—" : formatCount(count)}
      </span>
      <span className="text-muted-foreground">
        {t(`application.words.${word}`, { count: count ?? 2 })}
      </span>
    </>
  );
  return (
    <li className="flex">
      {count !== null && count > 0 && link ? (
        <Link
          {...link}
          aria-label={t(`application.links.${word}`, { count, name, hours })}
          className={cn(
            pill,
            "hit-area hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
          )}
        >
          {value}
        </Link>
      ) : (
        <span className={cn(pill, "text-muted-foreground")}>{value}</span>
      )}
    </li>
  );
}
