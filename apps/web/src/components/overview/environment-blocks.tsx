import { servesAdmin } from "@repo/schemas";
import { Link } from "@tanstack/react-router";
import { AppWindow, Server } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation, Trans } from "react-i18next";

import {
  useListEnvironmentWorkflows,
  useReadEnvironmentPlan,
  useReadEnvironmentRunFacets,
} from "#src/api/generated/api";
import type { EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { overallOf } from "#src/components/environment-switch";
import { ApplicationRuns, useApplicationDays } from "#src/components/overview/application-runs";
import { STATS_REVISION } from "#src/components/overview/run-charts";
import type { UpState } from "#src/components/overview/tiles";
import { lookOf, StateDisc } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { Summary } from "#src/components/ui/disclosure";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { awaitsTheTool } from "#src/lib/applications-read";
import { isOutboxLate } from "#src/lib/engine";
import { problemSaid, uncountedOf } from "#src/lib/environment";
import { formatCount, listOf } from "#src/lib/format";
import {
  applicationLink,
  databaseLink,
  type EnvironmentPlace,
  environmentSettingsLink,
  runsLink,
  workflowsLink,
} from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** « a et b », « a, b et 3 autres »: the names of a few, the count of the rest. */
export function namesOf(names: string[], shown = 2) {
  if (names.length <= shown) {
    return listOf(names);
  }
  const rest = names.length - shown;
  return listOf([...names.slice(0, shown), i18n.t("dashboard:health.others", { count: rest })]);
}

/** A cell of the band of the health: a label, a value, a line under it, and where it leads. */
function HealthCell({
  label,
  value,
  tone,
  children,
  link,
}: {
  label: string;
  value: ReactNode;
  tone?: string | undefined;
  children?: ReactNode;
  link?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("text-lg font-semibold", tone)}>{value}</dd>
      {/* A line kept from the start: the band keeps its height as the figures come. */}
      <dd className="min-h-4 text-xs text-muted-foreground">{children}</dd>
      {/* In a <dd>: a group of a list of definitions holds terms and definitions only. */}
      {link && <dd className="flex">{link}</dd>}
    </div>
  );
}

/**
 * How the environment is doing, in three cells: its applications, its failures and the workflows
 * that failed, what is late. With no API deployed, the applications alone: nothing is said of what
 * is not there.
 */
export function HealthBand({ ids, health }: { ids: EnvironmentPlace; health: EnvironmentHealth }) {
  const { t } = useTranslation(["dashboard", "common"]);
  const look = overallOf(health, false);
  const environment = health.environment;
  const up = environment.state === "up" ? environment : undefined;
  return (
    <section aria-labelledby="health" className="flex flex-col gap-3">
      <h2 id="health" className="text-base font-semibold">
        {t("health.title")}
      </h2>
      <dl className="grid grid-cols-1 gap-3 @2xl/page:grid-cols-3">
        <HealthCell label={t("common:nav.applications")} value={look.words} tone={look.tone}>
          <Trans
            t={t}
            i18nKey="health.checked"
            components={{ when: <Time value={health.checkedAt} /> }}
          />
        </HealthCell>
        {environment.state !== "none" && (
          <>
            <FailuresCell
              ids={ids}
              up={up}
              answering={health.applications.some((application) => application.state === "up")}
            />
            <WatchCell ids={ids} up={up} />
          </>
        )}
      </dl>
    </section>
  );
}

function FailuresCell({
  ids,
  up,
  answering,
}: {
  ids: EnvironmentPlace;
  up: UpState | undefined;
  /** Whether an API of the environment answers: its runs may still not read. */
  answering: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const workflows = useListEnvironmentWorkflows(ids.projectId, ids.environmentId, {
    query: { ...environmentQuery, enabled: up !== undefined && (up.recent?.failed ?? 0) > 0 },
  });
  if (!up) {
    return (
      <HealthCell label={t("health.failures")} value="—">
        {answering ? t("health.runsUnread") : t("health.noAnswer")}
      </HealthCell>
    );
  }
  if (!up.recent) {
    return (
      <HealthCell label={t("health.failures")} value={formatCount(up.runs.failed ?? 0)}>
        {t("health.sinceStart")}
      </HealthCell>
    );
  }
  const failing = (workflows.data?.workflows ?? [])
    .filter((workflow) => (workflow.recent?.failed ?? 0) > 0)
    .map((workflow) => workflow.slug);
  return (
    <HealthCell
      label={t("health.failures")}
      value={t("health.failedIn", {
        failed: formatCount(up.recent.failed),
        hours: up.recent.hours,
      })}
      tone={up.recent.failed > 0 ? "text-status-failed" : undefined}
      link={
        up.recent.failed > 0 && (
          // Room between the lines when they wrap: two targets of 24 px at least.
          <span className="flex flex-wrap gap-x-3 gap-y-2">
            <Link
              {...workflowsLink(ids, { show: "failing" })}
              className={cn("hit-area text-xs", sentenceLink)}
            >
              {t("health.failingWorkflows")}
            </Link>
            <Link
              {...runsLink(ids, { status: "failed" })}
              className={cn("hit-area text-xs", sentenceLink)}
            >
              {t("health.allFailures")}
            </Link>
          </span>
        )
      }
    >
      {up.recent.failed === 0 ? (
        t("health.noFailure")
      ) : (
        <>
          {failing.length > 0 && <span className="font-mono">{namesOf(failing)}</span>}
          {up.lastFailedAt && (
            <>
              {failing.length > 0 && " · "}
              <Trans
                t={t}
                i18nKey="health.last"
                components={{ when: <Time value={up.lastFailedAt} /> }}
              />
            </>
          )}
        </>
      )}
    </HealthCell>
  );
}

function WatchCell({ ids, up }: { ids: EnvironmentPlace; up: UpState | undefined }) {
  const { t } = useTranslation("dashboard");
  // The clock of the page: how long the oldest emission has waited, moving on with it.
  const now = useNow();
  if (!up) {
    return <HealthCell label={t("health.watch")} value="—" />;
  }
  const overdue = up.overdue;
  const outbox = up.outbox;
  if (overdue && overdue.runs > 0) {
    const first = overdue.workflows?.[0];
    return (
      <HealthCell
        label={t("health.watch")}
        value={t("health.lateRuns", { count: overdue.runs })}
        tone="text-status-waiting"
        link={
          <Link
            {...workflowsLink(ids, { show: "late" })}
            className={cn("hit-area self-start text-xs", sentenceLink)}
          >
            {t("health.lateWorkflows")}
          </Link>
        }
      >
        {first ? (
          <Trans
            t={t}
            i18nKey="health.shouldResume"
            values={{ workflow: first.slug }}
            components={{
              name: <span className="font-mono" />,
              when: <Time value={first.oldest} />,
            }}
          />
        ) : (
          overdue.oldest && (
            <Trans
              t={t}
              i18nKey="health.oldestShouldResume"
              components={{ when: <Time value={overdue.oldest} /> }}
            />
          )
        )}
      </HealthCell>
    );
  }
  // Late from the same wait as on the page of the database.
  if (isOutboxLate(outbox, now)) {
    return (
      <HealthCell
        label={t("health.watch")}
        value={t("health.pendingEvents", { count: outbox.pending })}
        tone="text-status-waiting"
        link={
          <Link
            {...databaseLink(ids, "engine")}
            className={cn("hit-area self-start text-xs", sentenceLink)}
          >
            {t("health.database")}
          </Link>
        }
      >
        <Trans
          t={t}
          i18nKey="health.oldestSince"
          components={{ when: <Time value={outbox.oldest} /> }}
        />
      </HealthCell>
    );
  }
  return (
    <HealthCell label={t("health.watch")} value="0">
      {t("health.nothingLate")}
    </HealthCell>
  );
}

/** The runs of the environment by application: what each API's workflows did. */
export function RunsByApplication({
  project,
  health,
}: {
  project: Project;
  health: EnvironmentHealth;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const apis = project.applications.filter((application) => servesAdmin(application));
  if (apis.length < 2) {
    return null;
  }
  return (
    <details className="group rounded-xl border bg-card">
      <Summary className="rounded-xl px-4 py-2.5 text-sm font-medium hover:bg-row-hover pointer-coarse:min-h-11 pointer-coarse:py-3">
        {t("byApplication.title")}
      </Summary>
      <div className="overflow-x-auto border-t">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th scope="col" className="px-4 py-2 font-medium">
                {t("common:words.application")}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t("byApplication.active")}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t("byApplication.started")}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t("byApplication.failed")}
              </th>
            </tr>
          </thead>
          <tbody>
            {apis.map((application) => {
              const figures = health.applications.find(
                (item) => item.applicationId === application.id,
              )?.figures;
              return (
                <tr key={application.id} className="border-t">
                  <th scope="row" className="px-4 py-2 text-left font-normal">
                    {application.name}
                  </th>
                  <td className="px-4 py-2 text-right font-mono tabular-nums">
                    {figures ? formatCount(figures.active) : "—"}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums">
                    {figures?.recent ? formatCount(figures.recent.runs) : "—"}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums">
                    {figures?.recent ? formatCount(figures.recent.failed) : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/**
 * Each application in the environment, in the order declared: how it answers, its address, and
 * for an API what its workflows did; for a web app the status of its page.
 */
export function ApplicationCards({
  project,
  ids,
  environmentName,
  health,
}: {
  project: Project;
  ids: EnvironmentPlace;
  environmentName: string;
  health: EnvironmentHealth;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const environment = project.environments.find((candidate) => candidate.id === ids.environmentId);
  const dayBefore = useDayBefore(ids, health);
  // From revision 8, the runs of each API by the hour (P6 A); its tiles before (P6 B).
  const days = useApplicationDays(ids, health);
  return (
    <section
      id="applications"
      aria-labelledby="applications-title"
      className="flex scroll-mt-[calc(var(--header-h)+1rem)] flex-col gap-3"
    >
      <h2 id="applications-title" className="text-base font-semibold">
        {t("common:nav.applications")}
      </h2>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3">
        {project.applications.map((application) => {
          const deployment = environment?.deployments.find(
            (candidate) => candidate.applicationId === application.id,
          );
          const state = health.applications.find((item) => item.applicationId === application.id);
          const look = lookOf(deployment !== undefined, state, false);
          const awaited = awaitsTheTool(environment, application);
          const Icon = application.type === "web" ? AppWindow : Server;
          return (
            <li
              key={application.id}
              className={cn(
                "flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4",
                !deployment && "border-dashed bg-transparent",
              )}
            >
              <div className="flex items-center gap-2">
                <span aria-hidden className="relative flex shrink-0">
                  <Icon className={cn("size-4", look.tone)} />
                  <StateDisc disc={look.disc} />
                </span>
                {/* Cut in its own box, not in the heading's: the target of its link stays whole. */}
                <h3 className="flex min-w-0 font-medium" title={application.name}>
                  <Link
                    {...applicationLink(ids, application.slug)}
                    className={cn("hit-area flex min-w-0", textLink)}
                  >
                    <span className="truncate">{application.name}</span>
                  </Link>
                </h3>
                <span className="font-mono text-xs text-muted-foreground">{application.slug}</span>
              </div>
              {!deployment ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    {t("cards.notDeployedIn", { environment: environmentName })}
                  </p>
                  {awaited === undefined ? (
                    <Link
                      {...environmentSettingsLink(ids)}
                      hash={application.slug}
                      className={cn("hit-area self-start text-sm", sentenceLink)}
                    >
                      {t("cards.addAddress")}
                    </Link>
                  ) : (
                    <p className="text-sm text-muted-foreground">{awaited}</p>
                  )}
                </>
              ) : (
                <>
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className={look.tone}>{look.short}</span>
                    <code className="min-w-0 font-mono text-xs wrap-anywhere text-muted-foreground">
                      {deployment.url}
                    </code>
                  </p>
                  {state && state.state !== "up" ? (
                    <div className="flex flex-col gap-1 text-sm">
                      <p className="text-muted-foreground">
                        {problemSaid(state.state, environment)}
                        {state.message && (
                          <span className="block text-xs wrap-anywhere">{state.message}</span>
                        )}
                      </p>
                      {state.state === "refused" && environment?.deployedByTool !== true && (
                        <Link
                          {...environmentSettingsLink(ids)}
                          hash={application.slug}
                          className={cn("hit-area self-start", sentenceLink)}
                        >
                          {t("cards.replaceKey", { name: application.name })}
                        </Link>
                      )}
                    </div>
                  ) : application.type === "web" ? (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                      <dt className="text-muted-foreground">{t("cards.response")}</dt>
                      <dd>{state?.http ? `HTTP ${state.http.status}` : "—"}</dd>
                      <dt className="text-muted-foreground">{t("cards.checked")}</dt>
                      <dd>
                        <Time value={health.checkedAt} />
                      </dd>
                    </dl>
                  ) : state?.state === "up" && state.figures === null ? (
                    <p className="text-sm text-muted-foreground">{uncountedOf(state, health)}</p>
                  ) : days.counted ? (
                    <ApplicationRuns
                      ids={ids}
                      name={application.name}
                      figures={state?.figures ?? null}
                      day={days.dayOf(application.id)}
                      failed={days.failed}
                    />
                  ) : (
                    <ApplicationTiles
                      figures={state?.figures ?? null}
                      before={dayBefore(application.id)}
                    />
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What the workflows of an application did, as the project counted them. */
type Figures = NonNullable<EnvironmentHealth["applications"][number]["figures"]>;

/**
 * The runs each API's workflows started in the window before the last `hours` of the project,
 * and those of them that failed: what its tiles compare with (P6 B of the big test, until the
 * statistics of the admin API draw them hour by hour). Revision 3 counts the runs of a window by
 * workflow, which the description of each API gives to it. The window goes back by five minutes
 * at a time: its counts barely move, and the page does not read them at every check.
 */
function useDayBefore(ids: EnvironmentPlace, health: EnvironmentHealth) {
  const environment = health.environment;
  const recent = environment.state === "up" ? environment.recent : null;
  // Its tiles alone compare with the day before: from revision 8, the bars say when.
  const enabled =
    environment.state === "up" &&
    environment.revision >= 3 &&
    environment.revision < STATS_REVISION &&
    recent !== null;
  const hours = (recent?.hours ?? 24) * 3_600_000;
  const step = 5 * 60_000;
  const to = Math.floor((Date.parse(health.checkedAt) - hours) / step) * step;
  const window = { from: new Date(to - hours).toISOString(), to: new Date(to).toISOString() };
  const options = { query: { enabled, retry: false, staleTime: step } };
  const started = useReadEnvironmentRunFacets(ids.projectId, ids.environmentId, window, options);
  const failed = useReadEnvironmentRunFacets(
    ids.projectId,
    ids.environmentId,
    { ...window, status: "failed" },
    options,
  );
  const plan = useReadEnvironmentPlan(ids.projectId, ids.environmentId, {
    query: { enabled, retry: false, staleTime: 60_000 },
  });
  return (applicationId: string) => {
    const workflows = plan.data?.applications.find(
      (application) => application.applicationId === applicationId,
    )?.plan?.workflows;
    if (!started.data || !failed.data || !workflows) {
      return undefined;
    }
    const sum = (counts: Record<string, number>) =>
      workflows.reduce((total, workflow) => total + (counts[workflow.slug] ?? 0), 0);
    return {
      hours: recent!.hours,
      runs: sum(started.data.workflow),
      failed: sum(failed.data.workflow),
    };
  };
}

/** The window before, as a sentence ends with it: « la veille », or « les 6 h d'avant ». */
function beforeOf(hours: number) {
  return hours === 24
    ? i18n.t("dashboard:change.dayBefore")
    : i18n.t("dashboard:change.hoursBefore", { hours });
}

/**
 * How a count moved from the window before: « +56 sur la veille », « comme la veille ». More
 * failures than before reads in the colour of a failure, fewer in that of a success; the runs
 * started are neither good nor bad.
 */
function Change({
  now,
  before,
  hours,
  worse,
}: {
  now: number;
  before: number;
  hours: number;
  worse?: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const difference = now - before;
  const sign = difference > 0 ? "+" : "−";
  return (
    <span
      className={cn(
        worse && difference > 0 && "text-status-failed",
        worse && difference < 0 && "text-status-completed",
      )}
    >
      {difference === 0
        ? t("change.same", { before: beforeOf(hours) })
        : t("change.by", {
            change: `${sign}${formatCount(Math.abs(difference))}`,
            before: beforeOf(hours),
          })}
    </span>
  );
}

/** A tile of an application: a label, its count, and what to compare it with. */
function SmallTile({
  label,
  value,
  tone,
  children,
}: {
  label: string;
  value: string;
  tone?: string | false | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col rounded-lg border px-2.5 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("font-mono text-lg font-semibold tabular-nums", tone)}>{value}</dd>
      {/* Kept from the start: the tiles keep their height as the counts of the day before come. */}
      <dd className="min-h-4 text-xs text-muted-foreground">{children}</dd>
    </div>
  );
}

/**
 * What the workflows of an API did, in three tiles: the runs started and failed in the last hours,
 * each with how it moved from the window before when the project can count it, and its active
 * runs. When it last failed, under them.
 */
function ApplicationTiles({
  figures,
  before,
}: {
  figures: Figures | null;
  before: { hours: number; runs: number; failed: number } | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const recent = figures?.recent ?? null;
  const hours = recent?.hours ?? 24;
  return (
    <div className="flex flex-col gap-2">
      <dl className="grid auto-rows-fr grid-cols-3 gap-2">
        <SmallTile
          label={t("cards.startedIn", { hours })}
          value={recent ? formatCount(recent.runs) : "—"}
        >
          {recent && before && <Change now={recent.runs} before={before.runs} hours={hours} />}
        </SmallTile>
        <SmallTile
          label={t("cards.failedIn", { hours })}
          value={recent ? formatCount(recent.failed) : "—"}
          tone={recent !== null && recent.failed > 0 && "text-status-failed"}
        >
          {recent && before && (
            <Change now={recent.failed} before={before.failed} hours={hours} worse />
          )}
        </SmallTile>
        <SmallTile
          label={t("byApplication.active")}
          value={figures ? formatCount(figures.active) : "—"}
        >
          {t("cards.now")}
        </SmallTile>
      </dl>
      {figures?.lastFailedAt && (
        <p className="text-xs text-muted-foreground">
          <Trans
            t={t}
            i18nKey="cards.lastFailure"
            components={{ when: <Time value={figures.lastFailedAt} /> }}
          />
        </p>
      )}
    </div>
  );
}
