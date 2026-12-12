import { keepPreviousData } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { useReadEnvironmentPlan, useReadEnvironmentRunStats } from "#src/api/generated/api";
import type { EnvironmentHealth } from "#src/api/generated/api.schemas";
import { useBucketLabels } from "#src/components/charts/buckets";
import { MiniBars } from "#src/components/charts/mini-bars";
import { STATS_REVISION } from "#src/components/overview/run-charts";
import { Time } from "#src/components/time";
import { ACTIVE } from "#src/components/workflow-view";
import { countOf, formatCount, ofName } from "#src/lib/format";
import { type EnvironmentPlace, runsLink } from "#src/lib/links";
import { statsQuery } from "#src/lib/polling";
import { usePreference } from "#src/lib/preferences";
import { PERIODS, sumPerBucket, windowStart } from "#src/lib/stats";
import { useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** What the workflows of an application did, as the project counted them. */
type Figures = NonNullable<EnvironmentHealth["applications"][number]["figures"]>;

/** The runs of an API over the last 24 hours, by the hour, from the workflows it describes. */
export type ApplicationDay = {
  workflows: string[];
  completed: number[];
  failed: number[];
  labels: string[];
};

/**
 * The runs of the last 24 hours of each API of an environment, by the hour (P6 A of the big test):
 * one read of the statistics of revision 8 for every workflow, summed by the workflows each API
 * describes in the plan. The same read as the launches of the charts: React Query asks once.
 * `undefined` while either is read, `null` for a project that does not count by the hour.
 */
export function useApplicationDays(ids: EnvironmentPlace, health: EnvironmentHealth) {
  const environment = health.environment;
  const counted = environment.state === "up" && environment.revision >= STATS_REVISION;
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const now = useNow();
  const from = windowStart("24h", now, timeZone);
  const stats = useReadEnvironmentRunStats(
    ids.projectId,
    ids.environmentId,
    { from, bucket: PERIODS["24h"].bucket },
    { query: { ...statsQuery, enabled: counted, placeholderData: keepPreviousData } },
  );
  const plan = useReadEnvironmentPlan(ids.projectId, ids.environmentId, {
    query: { enabled: counted, retry: false, staleTime: 60_000 },
  });
  const labels = useBucketLabels(stats.data);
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
      const mine = stats.data.workflows.filter((workflow) => workflows.includes(workflow.slug));
      const length = stats.data.buckets.length;
      return {
        workflows,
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
            label={`Runs ${ofName(name)} par heure sur 24 h : ${countOf(done, "terminé", "terminés")}, ${countOf(lost, "échoué", "échoués")}.`}
          />
        ) : (
          failed && (
            <p className="text-xs text-muted-foreground">
              Ses runs par heure n'ont pas pu se lire.
            </p>
          )
        )}
      </div>
      <ul aria-label={`Runs ${ofName(name)}`} className="flex flex-wrap gap-1.5">
        <Pill
          count={figures?.active ?? null}
          words={() => "en cours"}
          tail={`, runs ${ofName(name)}`}
          link={workflow && runsLink(ids, { workflow, status: ACTIVE })}
        />
        <Pill
          count={recent?.runs ?? null}
          words={(n) => (n > 1 ? "lancés" : "lancé")}
          tail={` en ${recent?.hours ?? 24} h, runs ${ofName(name)}`}
          link={workflow && runsLink(ids, { workflow, since: `${recent?.hours ?? 24}h` })}
        />
        <Pill
          count={recent?.failed ?? null}
          words={(n) => (n > 1 ? "échecs" : "échec")}
          tail={` en ${recent?.hours ?? 24} h ${ofName(name)}`}
          link={
            workflow &&
            runsLink(ids, { workflow, status: "failed", since: `${recent?.hours ?? 24}h` })
          }
          failure
        />
      </ul>
      {figures?.lastFailedAt && (
        <p className="text-xs text-muted-foreground">
          Dernier échec <Time value={figures.lastFailedAt} />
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
  words,
  tail,
  link,
  failure = false,
}: {
  count: number | null;
  words: (n: number) => string;
  /** What its name says after what it shows, for a screen reader: « en 24 h, runs de l'API ». */
  tail: string;
  link: ReturnType<typeof runsLink> | undefined | "";
  failure?: boolean;
}) {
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
      <span className="text-muted-foreground">{words(count ?? 2)}</span>
    </>
  );
  return (
    <li className="flex">
      {count !== null && count > 0 && link ? (
        <Link
          {...link}
          aria-label={`${formatCount(count)} ${words(count)}${tail}`}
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
