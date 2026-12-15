import { type IndexedWorkflow, type OutlineNode, readFile } from "@repo/element-index";
import { Link, useNavigate } from "@tanstack/react-router";
import { Ban, CodeXml, FlaskConical, Hourglass } from "lucide-react";
import { Fragment, type ReactNode, useId, useMemo, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import {
  useGetRepository,
  useListEnvironmentRuns,
  useListEnvironmentWorkflows,
  useReadApplicationRoutes,
  useReadElementIndex,
  useReadEnvironmentPlan,
  useReadRepositoryFile,
  useReadVersionHistory,
} from "#src/api/generated/api";
import type {
  Environment,
  EnvironmentPlan,
  Project,
  VersionHistory,
} from "#src/api/generated/api.schemas";
import { type FluxRow, fluxGraph } from "#src/components/flux/graph";
import { LoadError, Loading, StaleNotice } from "#src/components/load-state";
import { Markdown } from "#src/components/markdown";
import { Organigram } from "#src/components/organigram/organigram";
import { Pile } from "#src/components/organigram/pile";
import { PageHeading } from "#src/components/page-heading";
import { RouteDoc, routeOf } from "#src/components/routes";
import { RestoreVersion } from "#src/components/run/restore-version";
import {
  ActionsUnavailable,
  useOperatorActions,
  WorkflowSwitch,
} from "#src/components/run/run-actions";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { RunStatusLabel, STATUS_TEXT, TONE_SURFACE } from "#src/components/status";
import { Time } from "#src/components/time";
import { buttonVariants } from "#src/components/ui/button";
import { InlineCode } from "#src/components/ui/inline-code";
import { type PageTab, PageTabs } from "#src/components/ui/page-tabs";
import { Segmented } from "#src/components/ui/segmented";
import { Shown } from "#src/components/ui/shown";
import { Switch } from "#src/components/ui/switch";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { lastUpOf, staleHealth, unverified, upOf } from "#src/lib/environment";
import { formatCount, listOfNodes, shortId } from "#src/lib/format";
import { useHiddenStats, useToggleHiddenStats } from "#src/lib/hidden-stats";
import {
  applicationLink,
  type EnvironmentPlace,
  fluxLink,
  projectEditorLink,
  runLink,
  runsLink,
  versionsHelpLink,
  workflowLink,
} from "#src/lib/links";
import { usePhone } from "#src/lib/media";
import { environmentQuery } from "#src/lib/polling";
import { problemOf } from "#src/lib/runs";
import { saidText } from "#src/lib/said";
import { testable } from "#src/lib/test-mode";
import { cn } from "#src/lib/utils";
import {
  currentReadTriggerOf,
  currentVersionOf,
  type DescribedWorkflow,
  httpTriggerOf,
  type ReadWorkflow,
  triggerText,
} from "#src/lib/workflow-rows";

/** The runs a workflow keeps that are not finished. */
export const ACTIVE = ["pending", "running", "sleeping", "waiting", "paused", "blocked"] as const;

/** The revision of the admin API that knows the status `blocked`. */
export const BLOCKED_REVISION = 13;

/**
 * The runs not finished, as a filter of the list of runs: a project before revision 13 refuses
 * `blocked`, which it never gives anyway.
 */
export const activeFilter = (revision: number) =>
  revision >= BLOCKED_REVISION ? ACTIVE : ACTIVE.filter((status) => status !== "blocked");

/** Who hears an event, after its name: « , qui lance a et débloque b ». */
function Heard({
  event,
  place,
}: {
  event: { listeners: FluxRow[]; waiters: FluxRow[] };
  place: EnvironmentPlace;
}) {
  const { t } = useTranslation("workflow");
  const starts = event.listeners.length > 0;
  const unblocks = event.waiters.length > 0;
  if (!starts && !unblocks) {
    return <span className="text-muted-foreground">{t("heardBy.nothing")}</span>;
  }
  return (
    <Trans
      t={t}
      i18nKey={
        starts && unblocks ? "heardBy.both" : starts ? "heardBy.started" : "heardBy.unblocked"
      }
      components={{
        started: rowsOf(event.listeners, place),
        unblocked: rowsOf(event.waiters, place),
      }}
    />
  );
}

/** The parts of the page of a workflow. */
export const WORKFLOW_TABS = ["overview", "documentation", "runs", "versions"] as const;
export type WorkflowTab = (typeof WORKFLOW_TABS)[number];

/** How many of its last runs the page lists. */
export const LAST_RUNS = 10;

/** The check of the environment, as the page reads it. */
type HealthCheck = ReturnType<typeof useEnvironmentHealth>;

/** The read of the descriptions of the APIs of the environment, as the page holds it. */
interface PlanRead {
  data: EnvironmentPlan | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}

/** A workflow and its application, linked: « ship-order (Expéditions) ». */
function RowLink({ row, place }: { row: FluxRow; place: EnvironmentPlace }) {
  return (
    <span>
      <Link
        {...workflowLink(place, row.slug)}
        className={cn("hit-area font-mono text-[0.8rem]", textLink)}
      >
        {row.slug}
      </Link>{" "}
      <span className="text-muted-foreground">({row.application.name})</span>
    </span>
  );
}

/** Rows in a sentence: « a, b et c ». */
function rowsOf(rows: FluxRow[], place: EnvironmentPlace) {
  return (
    <Shown
      what={listOfNodes(rows).map((part, index) =>
        typeof part === "string" ? (
          <Fragment key={index}>{part}</Fragment>
        ) : (
          <RowLink key={part.key} row={part} place={place} />
        ),
      )}
    />
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

/**
 * Why the runs of the workflow do not read: the check of the environment failed, or found that no
 * API answers there. Its activity and its last runs say it the same way.
 */
function Unreachable({ health, environment }: { health: HealthCheck; environment: Environment }) {
  const { t } = useTranslation(["workflow", "common"]);
  if (!health.data) {
    return health.isError ? (
      <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
    ) : (
      <Loading>{t("common:checkingEnvironment")}</Loading>
    );
  }
  return (
    <p className="text-sm text-muted-foreground">
      {t("noAnswer.runs", { environment: environment.name })}
    </p>
  );
}

/**
 * A workflow of an environment: what it does, as its description and the others' say it (what
 * starts it, what it emits and who hears it, what it waits for), what it did lately, its versions,
 * its last runs. Its written documentation comes with the definition of the project. Not found
 * only once the check, the descriptions and the workflows of the database were read; the data
 * first: a read that fails after them keeps the page, said stale.
 */
export function WorkflowView({
  project,
  environment,
  slug,
  place,
  tab = "overview",
  onTab,
}: {
  project: Project;
  environment: Environment;
  slug: string;
  place: EnvironmentPlace;
  /** The part shown: its overview, its documentation, its last runs or its versions. */
  tab?: WorkflowTab;
  onTab: (tab: WorkflowTab) => void;
}) {
  const { t } = useTranslation(["workflow", "application", "common", "dashboard"]);
  const health = useEnvironmentHealth(place);
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: { ...environmentQuery, enabled: upOf(health) !== undefined },
  });
  // What the page draws: the last check that answered, kept when the next one fails.
  const up = lastUpOf(health.data);
  const graph = fluxGraph({
    applications: project.applications,
    environment,
    plan: plan.data,
    workflows: workflows.data,
    health: health.data,
  });
  const row = [...graph.rows.values()].find((candidate) => candidate.slug === slug);
  const read = workflows.data?.workflows.find((candidate) => candidate.slug === slug);
  const described = describedOf(plan.data, slug);
  const durable = row ? !row.inRequest : read !== undefined;
  const operator = useOperatorActions({ ids: place, project, environment });
  const history = useVersionHistory(project, environment, slug, durable);
  const stale = (
    <StaleNotice query={health} why={unverified()}>
      {staleHealth()}
    </StaleNotice>
  );

  if (!row && !read) {
    return (
      <>
        <PageHeading className="font-mono">{slug}</PageHeading>
        {stale}
        <NotFound health={health} plan={plan} workflows={workflows} environment={environment} />
      </>
    );
  }

  const name = row?.name ?? read?.name ?? slug;
  const listened = row?.listens
    ? graph.events.find((event) => event.name === row.listens)
    : undefined;
  const late = up?.overdue?.workflows?.find((item) => item.slug === slug);
  const active = read
    ? ACTIVE.reduce((sum, status) => sum + (read.runs[status] ?? 0), 0)
    : undefined;
  const numbers = versionsOf(described, read, history.data);
  const current = read?.currentVersion ?? described?.version;
  const started = history.data?.versions.find((version) => version.version === current);

  const tabs: PageTab<WorkflowTab>[] = [
    {
      value: "overview",
      label: t("application:tabs.overview"),
      content: (
        <>
          <section aria-labelledby="what-it-does" className="flex flex-col gap-2">
            <h2 id="what-it-does" className="text-base font-semibold">
              {t("does.title")}
            </h2>
            {plan.isError && !plan.data && (
              <LoadError onRetry={plan.refetch}>{t("does.unread")}</LoadError>
            )}
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
              <Fact term={t("does.startedBy")}>
                {row?.trigger ?? triggerText(currentReadTriggerOf(read))}
                {listened && listened.emitters.length > 0 && (
                  <Trans
                    t={t}
                    i18nKey="emittedBy"
                    components={{ rows: rowsOf(listened.emitters, place) }}
                  />
                )}
              </Fact>
              {row && row.emits.length > 0 && (
                <Fact term={t("does.emits")}>
                  <ul className="flex flex-col gap-1">
                    {row.emits.map((emitted) => {
                      const event = graph.events.find((candidate) => candidate.name === emitted);
                      return (
                        <li key={emitted}>
                          <span className="font-mono">{emitted}</span>
                          {event && <Heard event={event} place={place} />}
                        </li>
                      );
                    })}
                  </ul>
                </Fact>
              )}
              {row && row.waits.length > 0 && (
                <Fact term={t("does.waitsFor")}>
                  <ul className="flex flex-col gap-1">
                    {row.waits.map((awaited) => {
                      const event = graph.events.find((candidate) => candidate.name === awaited);
                      return (
                        <li key={awaited}>
                          <span className="font-mono">{awaited}</span>
                          {event && event.emitters.length > 0 ? (
                            <Trans
                              t={t}
                              i18nKey="emittedBy"
                              components={{ rows: rowsOf(event.emitters, place) }}
                            />
                          ) : (
                            <span className="text-muted-foreground">{t("does.nobodyEmits")}</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </Fact>
              )}
            </dl>
            <WorkflowSteps project={project} environment={environment} slug={slug} />
            {row && (
              <p className="text-sm">
                <Link
                  {...fluxLink(place, { sel: row.key })}
                  className={cn("hit-area", sentenceLink)}
                >
                  {t("does.seeInFlow")}
                </Link>
              </p>
            )}
          </section>
          {durable && (
            <section aria-labelledby="activity" className="flex flex-col gap-2">
              <h2 id="activity" className="text-base font-semibold">
                {t("activity.title")}
              </h2>
              {!up ? (
                <Unreachable health={health} environment={environment} />
              ) : !workflows.data ? (
                workflows.isError ? (
                  <LoadError onRetry={workflows.refetch}>{t("activity.unread")}</LoadError>
                ) : health.isError ? (
                  // Not read while the check fails: the check is what to try again.
                  <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
                ) : (
                  <Loading>{t("runs.loading")}</Loading>
                )
              ) : !read ? (
                <p className="text-sm text-muted-foreground">
                  {t("activity.unknown", { environment: environment.name })}
                </p>
              ) : (
                <>
                  <StaleNotice query={workflows}>{t("activity.stale")}</StaleNotice>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                    {read.recent && (
                      <>
                        <Fact term={t("dashboard:tiles.startedIn", { hours: read.recent.hours })}>
                          <span className="font-mono">{formatCount(read.recent.runs)}</span>
                        </Fact>
                        <Fact term={t("dashboard:tiles.failedIn", { hours: read.recent.hours })}>
                          {read.recent.failed > 0 ? (
                            <Link
                              {...runsLink(place, { workflow: slug, status: "failed" })}
                              className={cn("hit-area font-mono underline", STATUS_TEXT.failed)}
                            >
                              {formatCount(read.recent.failed)}
                            </Link>
                          ) : (
                            <span className="font-mono">0</span>
                          )}
                        </Fact>
                      </>
                    )}
                    <Fact term={t("activity.unfinished")}>
                      <span className="font-mono">{formatCount(active ?? 0)}</span>
                    </Fact>
                    {late && (
                      <Fact term={t("application:late")}>
                        <span className="text-status-waiting">
                          <Trans
                            t={t}
                            i18nKey="activity.lateRuns"
                            count={late.runs}
                            components={{ when: <Time value={late.oldest} /> }}
                          />
                        </span>
                      </Fact>
                    )}
                    <Fact term={t("activity.lastRun")}>
                      <Time value={read.lastRunAt ?? null} />
                    </Fact>
                    <Fact term={t("activity.lastFailure")}>
                      <Time value={read.lastFailedAt ?? null} />
                    </Fact>
                  </dl>
                </>
              )}
            </section>
          )}
          <StatisticsSetting projectId={project.id} slug={slug} />
        </>
      ),
    },
    {
      value: "documentation",
      label: t("documentation.title"),
      content: (
        <WorkflowDocumentation
          plan={plan}
          described={described}
          row={row}
          environment={environment}
          place={place}
        />
      ),
    },
  ];
  if (durable) {
    tabs.push({
      value: "runs",
      label: t("runs.title"),
      content: <LastRuns slug={slug} place={place} health={health} environment={environment} />,
    });
  }
  tabs.push({
    value: "versions",
    label: t("versions.title"),
    count: numbers.length,
    content: (
      <section aria-labelledby="versions" className="flex flex-col gap-2">
        <h2 id="versions" className="sr-only">
          {t("versions.title")}
        </h2>
        {(read?.versions ?? [])
          .filter((version) => version.status === "retired" && (version.unfinished ?? 0) > 0)
          .map((version) => (
            <div
              key={version.version}
              className={cn(
                "flex flex-col items-start gap-2 rounded-lg px-3 py-2 text-sm",
                TONE_SURFACE.danger,
              )}
            >
              <p>
                {t("versions.codeGone", {
                  count: version.unfinished!,
                  version: String(version.version),
                  environment: environment.name,
                })}
              </p>
              <RestoreVersion
                project={project}
                environment={environment}
                workflow={slug}
                version={version.version}
                runs={version.unfinished!}
              />
            </div>
          ))}
        <Versions numbers={numbers} described={described} read={read} history={history.data} />
        <p className="text-sm">
          <Link {...versionsHelpLink()} className={textLink}>
            {t("versions.how")}
          </Link>
        </p>
      </section>
    ),
  });
  // A tab it has not: its overview.
  const shown = tabs.some((item) => item.value === tab) ? tab : "overview";

  return (
    <>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <PageHeading className="font-mono">{slug}</PageHeading>
          {name !== slug && <p className="text-muted-foreground">{name}</p>}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {durable && current !== undefined && (
              // The commit that created the version (ADR 0022): its id, unique where the number
              // is not, once the history of its branch is read.
              <span className="font-mono" title={t("currentVersion")}>
                v{current}
                {started && (
                  <>
                    {" · "}
                    <abbr title={started.commit} className="no-underline">
                      {started.commit.slice(0, 7)}
                    </abbr>
                  </>
                )}
              </span>
            )}
            {row && (
              <Link
                {...applicationLink(place, row.application.slug)}
                className={cn("hit-area", textLink)}
              >
                {row.application.name}
              </Link>
            )}
            {described?.module && (
              <span className="font-mono text-xs text-muted-foreground">
                {t("module", { module: described.module })}
              </span>
            )}
            <span className="text-muted-foreground">{durable ? t("durable") : t("inRequest")}</span>
            {(row?.disabled || read?.enabled === false) && (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Ban aria-hidden className="size-3.5" /> {t("disabled")}
              </span>
            )}
            {late && (
              <span className="inline-flex items-center gap-1 text-status-waiting">
                <Hourglass aria-hidden className="size-3.5" /> {t("application:late")}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* What the page of a workflow is for, most often: its code (lot 4 of the big test). */}
          <Link
            {...projectEditorLink(project.slug, {
              branch: environment.branch ?? undefined,
              workflow: slug,
            })}
            className={cn(buttonVariants(), "hit-area")}
          >
            <CodeXml aria-hidden data-icon="inline-start" />
            {t("common:actions.openInEditor")}
          </Link>
          {/* Where the environment has a test mode, Local or Dev: tried from its page, with no
              guess that « Tester » is in the editor (test of 2026-12-13, J19). */}
          {testable(environment) && (
            <Link
              {...projectEditorLink(project.slug, {
                branch: environment.branch ?? undefined,
                workflow: slug,
                test: true,
              })}
              className={cn(buttonVariants({ variant: "outline" }), "hit-area")}
            >
              <FlaskConical aria-hidden data-icon="inline-start" />
              {t("test")}
            </Link>
          )}
          {durable && read && (
            <WorkflowSwitch operator={operator} workflow={slug} enabled={read.enabled} />
          )}
        </div>
      </div>
      {durable && read && (
        <ActionsUnavailable operator={operator} workflow={slug} environment={environment} />
      )}
      {operator.dialog}
      {stale}
      <StaleNotice query={plan}>{t("descriptionsStale")}</StaleNotice>
      <PageTabs label={t("parts", { workflow: slug })} value={shown} onChange={onTab} tabs={tabs} />
    </>
  );
}

/**
 * A slug that neither a description nor the database gives: said so only once the check, the
 * descriptions and the workflows of the database were read; else what could not be read.
 */
function NotFound({
  health,
  plan,
  workflows,
  environment,
}: {
  health: HealthCheck;
  plan: PlanRead;
  workflows: { data: unknown; isError: boolean; refetch: () => unknown };
  environment: Environment;
}) {
  const { t } = useTranslation(["workflow", "common"]);
  if (plan.isPending || (!health.data && !health.isError)) {
    return <Loading>{t("loading")}</Loading>;
  }
  if (!health.data) {
    return <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>;
  }
  if (plan.isError && !plan.data) {
    return <LoadError onRetry={plan.refetch}>{t("descriptionsUnread")}</LoadError>;
  }
  const state = health.data.environment.state;
  if (state === "none") {
    return <p className="text-sm">{t("common:noApiIn", { name: environment.name })}</p>;
  }
  if (state !== "up") {
    return (
      <LoadError onRetry={health.refetch}>
        {t("noAnswer.workflow", { environment: environment.name })}
      </LoadError>
    );
  }
  if (!workflows.data) {
    return workflows.isError ? (
      <LoadError onRetry={workflows.refetch}>{t("databaseUnread")}</LoadError>
    ) : health.isError ? (
      // Not read while the check fails: the check is what to try again.
      <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
    ) : (
      <Loading>{t("loading")}</Loading>
    );
  }
  return <p className="text-sm">{t("unknown", { environment: environment.name })}</p>;
}

/**
 * Its written documentation, then how to call the route that starts it, read from the OpenAPI of
 * its API once this part is shown. Nothing is said missing before its description was read.
 */
function WorkflowDocumentation({
  plan,
  described,
  row,
  environment,
  place,
}: {
  plan: PlanRead;
  described: DescribedWorkflow | undefined;
  row: FluxRow | undefined;
  environment: Environment;
  place: EnvironmentPlace;
}) {
  const { t } = useTranslation("workflow");
  // Called over HTTP: how to call its route, as the OpenAPI of its API says.
  const http = httpTriggerOf(described && currentVersionOf(described));
  const deployment = row
    ? environment.deployments.find((item) => item.applicationId === row.application.id)
    : undefined;
  const reads = http !== undefined && row !== undefined;
  const routes = useReadApplicationRoutes(
    place.projectId,
    place.environmentId,
    row?.application.id ?? "",
    { query: { enabled: reads, retry: false, staleTime: 60_000 } },
  );
  const route = http ? routeOf(routes.data?.routes, http.method, http.path) : undefined;
  const undocumented = http && (
    <p className="text-sm text-muted-foreground">
      <Trans
        t={t}
        i18nKey="documentation.undocumented"
        values={{ route: `${http.method} ${http.path}` }}
        components={{ code: <InlineCode /> }}
      />
    </p>
  );
  return (
    <section aria-labelledby="documentation" className="flex flex-col gap-3">
      <h2 id="documentation" className="sr-only">
        {t("documentation.title")}
      </h2>
      {!plan.data ? (
        plan.isError ? (
          <LoadError onRetry={plan.refetch}>{t("documentation.unread")}</LoadError>
        ) : (
          <Loading>{t("documentation.loading")}</Loading>
        )
      ) : (
        <>
          {described?.description ? (
            <Markdown source={described.description} />
          ) : (
            <p className="text-sm text-muted-foreground">{t("documentation.none")}</p>
          )}
          {http &&
            (!reads ? (
              undocumented
            ) : routes.data ? (
              <>
                <StaleNotice query={routes}>{t("route.stale")}</StaleNotice>
                {route && deployment ? (
                  <RouteDoc
                    route={route}
                    base={deployment.url}
                    place={place}
                    described={!described?.description}
                  />
                ) : (
                  undocumented
                )}
              </>
            ) : routes.isError ? (
              problemOf(routes.error) === "outdated" ? (
                undocumented
              ) : (
                <LoadError onRetry={routes.refetch}>{t("route.unread")}</LoadError>
              )
            ) : (
              <Loading>{t("route.loading")}</Loading>
            ))}
        </>
      )}
    </section>
  );
}

/** Its last runs, read once this part is shown, and while the environment answers. */
function LastRuns({
  slug,
  place,
  health,
  environment,
}: {
  slug: string;
  place: EnvironmentPlace;
  health: HealthCheck;
  environment: Environment;
}) {
  const { t } = useTranslation("workflow");
  const runs = useListEnvironmentRuns(
    place.projectId,
    place.environmentId,
    { workflow: slug, limit: LAST_RUNS },
    { query: { ...environmentQuery, enabled: upOf(health) !== undefined } },
  );
  if (!lastUpOf(health.data)) {
    return <Unreachable health={health} environment={environment} />;
  }
  return (
    <section aria-labelledby="last-runs" className="flex flex-col gap-2">
      <div className="flex items-baseline justify-end gap-3">
        <h2 id="last-runs" className="sr-only">
          {t("runs.title")}
        </h2>
        <Link
          {...runsLink(place, { workflow: slug })}
          className={cn("hit-area text-sm", sentenceLink)}
        >
          {t("runs.all")}
        </Link>
      </div>
      {!runs.data ? (
        runs.isError ? (
          <LoadError onRetry={runs.refetch}>{t("runs.unread")}</LoadError>
        ) : health.isError ? (
          // Not read while the check fails: the check is what to try again.
          <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
        ) : (
          <Loading>{t("runs.loading")}</Loading>
        )
      ) : (
        <>
          <StaleNotice query={runs}>{t("runs.stale")}</StaleNotice>
          {runs.data.runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("runs.none")}</p>
          ) : (
            <ul className="flex flex-col divide-y rounded-xl border">
              {runs.data.runs.map((run) => (
                <li key={run.id}>
                  <Link
                    {...runLink({ ...place, runId: run.id })}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm hover:bg-row-hover pointer-coarse:min-h-11"
                  >
                    <RunStatusLabel status={run.status} className="min-w-36" />
                    <Time value={run.createdAt} />
                    <span className="font-mono text-xs text-muted-foreground">
                      v{run.version} · {shortId(run.id)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** The workflow as the first API that describes it does. */
function describedOf(plan: EnvironmentPlan | undefined, slug: string) {
  for (const application of plan?.applications ?? []) {
    const found = application.plan?.workflows.find((workflow) => workflow.slug === slug);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/**
 * « Masquer des statistiques » (ADR 0022): a filter of the display, kept by the tool for the
 * whole project, which the project itself never hears of.
 */
function StatisticsSetting({ projectId, slug }: { projectId: string; slug: string }) {
  const { t } = useTranslation("workflow");
  const hidden = useHiddenStats(projectId);
  const toggle = useToggleHiddenStats(projectId);
  const label = useId();
  return (
    <section aria-labelledby="its-statistics" className="flex flex-col gap-2">
      <h2 id="its-statistics" className="text-base font-semibold">
        {t("statistics.title")}
      </h2>
      <div className="flex items-center gap-2 text-sm">
        <Switch
          aria-labelledby={label}
          aria-describedby={`${label}-help`}
          checked={hidden?.has(slug) ?? false}
          disabled={hidden === undefined || toggle.pending}
          onCheckedChange={(checked) => toggle.set(slug, checked)}
        />
        <span id={label}>{t("statistics.hide")}</span>
      </div>
      <p id={`${label}-help`} className="text-sm text-muted-foreground">
        {t("statistics.hint")}
      </p>
      {toggle.failed && (
        <p role="alert" className="text-sm text-destructive">
          {t("statistics.failed")}
        </p>
      )}
    </section>
  );
}

/**
 * The steps of a workflow, as the branch of the environment has its code, read only (ADR 0020):
 * its organigramme, or its pile on a phone, where a chart is too wide; each part opens the editor
 * at its line (test of 2026-12-13, J19). What the environment runs
 * may be a commit behind its branch, while it deploys: the heading names the branch. Nothing
 * where the project has no repository, or where the branch has not its file; a read that fails
 * says so.
 */
function WorkflowSteps({
  project,
  environment,
  slug,
}: {
  project: Project;
  environment: Environment;
  slug: string;
}) {
  const { t } = useTranslation("workflow");
  const navigate = useNavigate();
  const phone = usePhone();
  const [view, setView] = useState<"organigram" | "pile">();
  const shown = view ?? (phone ? "pile" : "organigram");
  const repository = useGetRepository(project.id, { query: { retry: false, staleTime: 60_000 } });
  const branch = repository.data?.workspace
    ? (environment.branch ?? repository.data.workspace.defaultBranch)
    : undefined;
  const index = useReadElementIndex(
    project.id,
    { branch: branch ?? "" },
    { query: { enabled: branch !== undefined, retry: false, staleTime: 30_000 } },
  );
  // The file of its newest version: an older one kept for its runs is a copy beside it.
  let path: string | undefined;
  let newest = -1;
  for (const element of index.data?.elements ?? []) {
    if (element.kind === "workflow" && element.slug === slug && element.version > newest) {
      path = element.path;
      newest = element.version;
    }
  }
  const file = useReadRepositoryFile(
    project.id,
    { branch: branch ?? "", path: path ?? "" },
    {
      query: {
        enabled: branch !== undefined && path !== undefined,
        retry: false,
        staleTime: 30_000,
      },
    },
  );
  const content =
    file.data?.encoding === "utf-8" && file.data.content !== null ? file.data.content : undefined;
  const workflow = useMemo(
    () =>
      path === undefined || content === undefined
        ? undefined
        : readFile(path, content).elements.find(
            (element): element is IndexedWorkflow =>
              element.kind === "workflow" && element.slug === slug,
          ),
    [path, content, slug],
  );
  if (branch === undefined) return null;
  if (index.isError || file.isError) {
    return (
      <p className="text-sm text-muted-foreground">
        <Trans
          t={t}
          i18nKey="steps.unread"
          values={{ branch }}
          components={{ code: <InlineCode /> }}
        />
      </p>
    );
  }
  if (index.isPending || (path !== undefined && file.isPending)) {
    return <Loading>{t("steps.loading")}</Loading>;
  }
  if (!workflow || path === undefined) return null;
  const openAt = (node: OutlineNode) =>
    void navigate(projectEditorLink(project.slug, { branch, path, line: node.at.line }));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="text-sm font-medium">
          <Trans
            t={t}
            i18nKey="steps.title"
            values={{ branch }}
            components={{
              aside: <span className="font-normal text-muted-foreground" />,
              code: <InlineCode />,
            }}
          />
        </h3>
        <Segmented
          className="ml-auto"
          label={t("steps.view")}
          size="sm"
          value={shown}
          options={[
            { value: "organigram", label: t("steps.flowchart") },
            { value: "pile", label: t("steps.stack") },
          ]}
          onChange={setView}
        />
      </div>
      {/* « Ouvrir dans l'éditeur » is the main button of the page, at its top. */}
      <p className="text-sm text-muted-foreground">{t("steps.readOnly")}</p>
      {shown === "organigram" ? (
        // As tall as a chart reads well in a page; it scrolls inside, as in the editor.
        <div className="h-[28rem] overflow-hidden rounded-lg border">
          <Organigram workflow={workflow} text={content} selected={undefined} onSelect={openAt} />
        </div>
      ) : (
        <Pile
          workflow={workflow}
          text={content}
          label={t("steps.of", { workflow: slug })}
          inPage
          selected={undefined}
          onSelect={openAt}
        />
      )}
    </div>
  );
}

/**
 * When each version of a durable workflow started, read in the history of the branch the
 * environment deploys (its default branch when it names none). Nothing for a project with no
 * repository in the tool, or a branch without the workflow: the page says less, nothing fails.
 */
function useVersionHistory(
  project: Project,
  environment: Environment,
  slug: string,
  durable: boolean,
) {
  const repository = useGetRepository(project.id, { query: { retry: false, staleTime: 60_000 } });
  const branch = environment.branch ?? repository.data?.workspace?.defaultBranch;
  return useReadVersionHistory(
    project.id,
    { branch: branch ?? "", slug },
    { query: { enabled: durable && branch !== undefined, retry: false, staleTime: 60_000 } },
  );
}

/** Why a version exists, as the history of its branch says it. */
function reasonsText(started: VersionHistory["versions"][number] | undefined, complete: boolean) {
  if (!started) return "—";
  if (started.reasons === null) return complete ? i18n.t("workflow:versions.first") : "—";
  if (started.reasons.length === 0) return i18n.t("workflow:versions.raised");
  const [first, ...rest] = started.reasons.map(saidText);
  return [`${first!.charAt(0).toUpperCase()}${first!.slice(1)}`, ...rest].join(", ");
}

/**
 * The numbers of its versions, as its description, the database and the history of its branch
 * give them, newest first.
 */
function versionsOf(
  described: DescribedWorkflow | undefined,
  read: ReadWorkflow | undefined,
  history: VersionHistory | undefined,
) {
  return [
    ...new Set([
      ...(described?.versions.map((version) => version.version) ?? []),
      ...(read?.versions.map((version) => version.version) ?? []),
      ...(history?.versions.map((version) => version.version) ?? []),
    ]),
  ].toSorted((a, b) => b - a);
}

/**
 * The state of a version: the current one; an older one the project still keeps for its runs, or
 * whose code no process alive has any more (revision 14). A version the database does not know
 * yet has no state to say.
 */
function stateOf(number: number, current: number | undefined, status: string | undefined) {
  if (number === current) {
    return i18n.t("workflow:versions.state.current");
  }
  if (status === undefined) {
    return "—";
  }
  return i18n.t(
    status === "retired" ? "workflow:versions.state.retired" : "workflow:versions.state.draining",
  );
}

/** Its versions, the current one first: what started each, what each emitted and waited for. */
function Versions({
  numbers,
  described,
  read,
  history,
}: {
  /** Their numbers, newest first. */
  numbers: number[];
  described: DescribedWorkflow | undefined;
  read: ReadWorkflow | undefined;
  history: VersionHistory | undefined;
}) {
  const { t } = useTranslation("workflow");
  // The database decides which version new runs take: the code of one app may be behind.
  const current = read?.currentVersion ?? described?.version;
  return (
    // Wider than a phone: it scrolls, and the keyboard reaches it to scroll it.
    <div
      tabIndex={0}
      role="region"
      aria-label={t("versions.its")}
      className="overflow-x-auto rounded-xl border outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-scroll=""
    >
      <table className="w-full text-sm">
        <thead className="border-b text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">{t("versions.version")}</th>
            <th className="px-3 py-2 font-medium">{t("versions.stateLabel")}</th>
            <th className="px-3 py-2 font-medium">{t("versions.unfinished")}</th>
            <th className="px-3 py-2 font-medium">{t("versions.why")}</th>
            <th className="px-3 py-2 font-medium">{t("versions.commit")}</th>
            <th className="px-3 py-2 font-medium">{t("versions.trigger")}</th>
            <th className="px-3 py-2 font-medium">{t("does.emits")}</th>
            <th className="px-3 py-2 font-medium">{t("does.waitsFor")}</th>
            <th className="px-3 py-2 font-medium">{t("versions.created")}</th>
          </tr>
        </thead>
        <tbody>
          {numbers.map((number) => {
            const told = described?.versions.find((version) => version.version === number);
            const kept = read?.versions.find((version) => version.version === number);
            const started = history?.versions.find((version) => version.version === number);
            return (
              <tr key={number} className="border-b last:border-0">
                <td className="px-3 py-2 font-mono whitespace-nowrap">v{number}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {stateOf(number, current, kept?.status)}
                </td>
                <td className="px-3 py-2 tabular-nums">
                  {kept?.unfinished === undefined ? "—" : formatCount(kept.unfinished)}
                </td>
                <td className="px-3 py-2">{reasonsText(started, history?.complete ?? false)}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {started ? (
                    <>
                      <abbr title={started.commit} className="font-mono text-xs no-underline">
                        {started.commit.slice(0, 7)}
                      </abbr>{" "}
                      <span className="text-muted-foreground">
                        · <Time value={started.at} />
                      </span>
                    </>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-3 py-2">{triggerText(told?.trigger ?? kept?.trigger)}</td>
                <td className="px-3 py-2 font-mono text-xs">
                  {told ? told.emits.join(", ") || "—" : "—"}
                </td>
                <td className="px-3 py-2 font-mono text-xs">
                  {told ? told.waits.join(", ") || "—" : "—"}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <Time value={kept?.createdAt ?? null} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
