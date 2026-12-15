import { Link } from "@tanstack/react-router";
import { Activity as ActivityIcon, AppWindow, CodeXml, Server } from "lucide-react";
import { Fragment, useId } from "react";
import { useTranslation } from "react-i18next";

import { useListEnvironmentWorkflows, useReadEnvironmentPlan } from "#src/api/generated/api";
import type { Environment, EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { useBucketLabels } from "#src/components/charts/buckets";
import { MiniBars } from "#src/components/charts/mini-bars";
import { LoadError, Loading, StaleNotice } from "#src/components/load-state";
import { STATS_REVISION } from "#src/components/overview/run-charts";
import { PageHeading } from "#src/components/page-heading";
import { startingWords, usePlanFollowsDev } from "#src/components/plan-follows-dev";
import { type BarLanguage, QueryBar } from "#src/components/query-bar";
import { lookOf, StateDisc, useEnvironmentHealth } from "#src/components/sidebar-place";
import { statusClass } from "#src/components/status";
import { Time } from "#src/components/time";
import { buttonVariants } from "#src/components/ui/button";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { byGroup, filedBy } from "#src/lib/application-groups";
import { useRunsOfTheDay } from "#src/lib/day-stats";
import { lastUpOf, staleHealth, unverified, upOf } from "#src/lib/environment";
import { countOf, formatCount } from "#src/lib/format";
import { type EnvironmentPlace, projectEditorLink, runsLink, workflowLink } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { barWords, plain } from "#src/lib/query-words";
import { cn } from "#src/lib/utils";
import {
  parseWorkflowQuery,
  workflowKeyOf,
  workflowQueryParts,
  type WorkflowsSearch,
} from "#src/lib/workflow-query";
import {
  keepsRow,
  type WorkflowFilter,
  type WorkflowGroup,
  workflowGroups,
  type WorkflowRow,
} from "#src/lib/workflow-rows";

const FILTERS = ["all", "failing", "late", "disabled"] as const satisfies WorkflowFilter[];

/**
 * The words of the bar of the page: an application, by its identifier (its name beside it), a
 * state, and the words of a slug or a name.
 */
function workflowBar(applications: { slug: string; name: string }[]): BarLanguage<WorkflowsSearch> {
  return {
    keys: [
      {
        word: barWords("workflowKeys").app,
        icon: AppWindow,
        hint: i18n.t("workflows:keyHints.app"),
      },
      {
        word: barWords("workflowKeys").show,
        icon: ActivityIcon,
        hint: i18n.t("workflows:keyHints.show"),
      },
    ],
    values: (key) =>
      workflowKeyOf().get(plain(key)) === "app"
        ? applications.map((application) => ({ word: application.slug, hint: application.name }))
        : FILTERS.filter((filter) => filter !== "all").map((filter) => ({
            word: barWords("workflowStates")[filter],
            hint: i18n.t(`workflows:filters.${filter}`),
          })),
    parse: parseWorkflowQuery,
    parts: workflowQueryParts,
  };
}

/**
 * The workflows of an environment: those the description of each API claims, under it, in the
 * order of the chain; then those of the database no description claims. Filtered by what they did
 * (counted on the whole list), by application and by words. The data first: a check or a read
 * that fails after it keeps them, said stale.
 */
export function WorkflowsList({
  project,
  environment,
  place,
  search,
  onSearch,
}: {
  project: Project;
  environment: Environment;
  place: EnvironmentPlace;
  search: WorkflowsSearch;
  onSearch: (change: Partial<WorkflowsSearch>) => void;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  const id = useId();
  const health = useEnvironmentHealth(place);
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: { ...environmentQuery, enabled: upOf(health) !== undefined },
  });
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const { starting } = usePlanFollowsDev(place, environment);
  const days = useWorkflowDays(place, health.data);
  const groups = workflowGroups({
    applications: project.applications,
    plan: plan.data,
    workflows: workflows.data,
    health: health.data,
  });
  const all = groups.flatMap((group) => group.rows);
  const filter: WorkflowFilter = search.show ?? "all";
  const words = (search.q ?? "").trim().toLowerCase();
  const shown = groups
    .filter((group) => !search.app || group.application?.slug === search.app)
    .map((group) => ({
      ...group,
      rows: group.rows.filter(
        (row) =>
          keepsRow[filter](row) &&
          (words === "" ||
            row.slug.toLowerCase().includes(words) ||
            row.name.toLowerCase().includes(words)),
      ),
    }))
    .filter((group) => group.rows.length > 0);
  const count = shown.reduce((sum, group) => sum + group.rows.length, 0);
  // Described when an API of the project gave its description, workflows or none: an application
  // with no workflow forms no group, and a project with none was told to regenerate (test of
  // 2026-12-13).
  const described = (plan.data?.applications ?? []).some(
    (item) =>
      item.plan !== null &&
      project.applications.some((application) => application.id === item.applicationId),
  );
  const applications = project.applications.filter((application) =>
    groups.some((group) => group.application?.id === application.id),
  );
  // An application of the address that no option holds: an option of its own, to let it go.
  const unlisted =
    search.app !== undefined && !applications.some((item) => item.slug === search.app)
      ? search.app
      : undefined;
  const unlistedName = project.applications.find((item) => item.slug === unlisted)?.name;

  return (
    <div className="flex flex-col gap-4">
      {/* As compact as the head of the runs: the heading, and the bar on its line. */}
      <div className="flex flex-wrap items-start gap-2">
        <div className="flex items-center self-start max-md:basis-full">
          <PageHeading className="mr-2">{t("common:nav.workflows")}</PageHeading>
        </div>
        <QueryBar
          label={t("search")}
          placeholder={t("searchHint")}
          language={workflowBar(applications)}
          query={search}
          live
          onApply={(next) => onSearch({ app: next.app, show: next.show, q: next.q })}
        />
      </div>
      {content()}
    </div>
  );

  /** Below the head: what the environment lets the page say. */
  function content() {
    if (!health.data) {
      return health.isError ? (
        <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
      ) : (
        <Loading>{t("common:checkingEnvironment")}</Loading>
      );
    }
    const stale = (
      <StaleNotice query={health} why={unverified()}>
        {staleHealth()}
      </StaleNotice>
    );
    if (health.data.environment.state === "none") {
      return (
        <>
          {stale}
          <p className="text-sm text-muted-foreground">
            {t("common:noApiIn", { name: environment.name })}
          </p>
        </>
      );
    }
    if (!lastUpOf(health.data)) {
      // Dev deploys: its applications start, and do not answer yet (test of 2026-12-13, J18).
      if (starting) {
        return <Loading>{startingWords(starting)}</Loading>;
      }
      return (
        <>
          {stale}
          <LoadError onRetry={health.refetch}>
            {t("noAnswer", { name: environment.name })}
          </LoadError>
        </>
      );
    }
    if (!workflows.data) {
      // Not read while the check fails: the check is what to try again.
      return workflows.isError ? (
        <LoadError onRetry={workflows.refetch}>{t("unread")}</LoadError>
      ) : health.isError ? (
        <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
      ) : (
        <Loading>{t("loading")}</Loading>
      );
    }
    if (plan.isPending) {
      return <Loading>{t("loading")}</Loading>;
    }

    return (
      <>
        {stale}
        <StaleNotice query={workflows}>{t("stale")}</StaleNotice>
        {plan.isError && !plan.data ? (
          <LoadError onRetry={plan.refetch}>{t("descriptionsUnread")}</LoadError>
        ) : (
          !described && (
            <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
              {t("undescribed", { name: environment.name, needed: 2 })}
            </p>
          )
        )}
        {/* The menus of the conditions: they and the chips of the bar say the same query. */}
        <div className="flex flex-wrap items-center gap-2">
          {(described || search.app !== undefined) && (
            <label className="flex items-center gap-2 text-sm">
              <span className="sr-only">{t("common:words.application")}</span>
              <Select
                value={search.app ?? ""}
                onChange={(event) => onSearch({ app: event.target.value || undefined })}
              >
                <option value="">{t("allApplications")}</option>
                {unlisted !== undefined && (
                  <option value={unlisted}>
                    {unlistedName
                      ? t("applicationUndescribed", { name: unlistedName })
                      : t("applicationUnknown", { name: unlisted })}
                  </option>
                )}
                {byGroup(applications).map(({ group, applications: grouped }) => {
                  const options = grouped.map((application) => (
                    <option key={application.id} value={application.slug}>
                      {application.name}
                    </option>
                  ));
                  return group === null ? (
                    options
                  ) : (
                    <optgroup key={group} label={group}>
                      {options}
                    </optgroup>
                  );
                })}
              </Select>
            </label>
          )}
          <Segmented
            label={t("which")}
            value={filter}
            options={FILTERS.map((value) => ({
              value,
              label: `${t(`filters.${value}`)} ${all.filter(keepsRow[value]).length}`,
            }))}
            onChange={(value) => onSearch({ show: value === "all" ? undefined : value })}
          />
        </div>
        <p id={`${id}-count`} role="status" className="sr-only">
          {t("shown", { count })}
        </p>
        <DaysUnread days={days} />
        {all.length === 0 && starting ? (
          // What answers while Dev deploys is the version before, or none: the list is not there
          // yet, which « Aucun workflow » would deny (test of 2026-12-13, J18).
          <Loading>{startingWords(starting)}</Loading>
        ) : all.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t(environment.deployedByTool ? "noneDeployedByTool" : "none", {
              name: environment.name,
            })}
          </p>
        ) : count === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noMatch")}</p>
        ) : (
          <WorkflowRows
            groups={shown}
            place={place}
            days={days}
            editor={{ project: project.slug, branch: environment.branch ?? undefined }}
            heads={
              described ? { environment, health: health.data, failed: health.isError } : undefined
            }
          />
        )}
      </>
    );
  }
}

/** What the head of each group says of its application, as the last check found it. */
export interface GroupHeads {
  environment: Environment;
  health: EnvironmentHealth;
  /** The last check failed: what it found before no longer holds. */
  failed: boolean;
}

/**
 * Workflows by group: a table from 48rem of the page, a card each on a phone. Each group under the
 * head of its application when `heads` are given (the rows come by application), its rows by
 * module, the root first, in the order they came in within each.
 */
/** Said where the runs by the hour of the workflows could not be read, never left as empty bars. */
export function DaysUnread({ days }: { days: ReturnType<typeof useWorkflowDays> }) {
  const { t } = useTranslation("workflows");
  if (!days?.failed) {
    return null;
  }
  return (
    <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">{t("hoursUnread")}</p>
  );
}

export function WorkflowRows({
  groups,
  place,
  heads,
  editor,
  days,
}: {
  groups: WorkflowGroup[];
  place: EnvironmentPlace;
  heads?: GroupHeads | undefined;
  /** Their runs by the hour, from revision 8; their two counts alone (P13 B) without them. */
  days?: WorkflowDays | undefined;
  /** Where each row opens its file; no editor column without it. */
  editor?: EditorPlace | undefined;
}) {
  return (
    <>
      <WorkflowsTable groups={groups} place={place} heads={heads} editor={editor} days={days} />
      <WorkflowCards
        groups={groups}
        place={place}
        headed={heads !== undefined}
        editor={editor}
        days={days}
      />
    </>
  );
}

/** The head of a group: its application, how it answers, how many workflows it has. */
function GroupHead({
  group,
  heads: { environment, health, failed },
}: {
  group: WorkflowGroup;
  heads: GroupHeads;
}) {
  const { t } = useTranslation("workflows");
  if (!group.application) {
    return <span className="font-medium">{t("outside")}</span>;
  }
  const application = group.application;
  const deployed = environment.deployments.some(
    (deployment) => deployment.applicationId === application.id,
  );
  const look = lookOf(
    deployed,
    health.applications.find((item) => item.applicationId === application.id),
    failed,
  );
  const Icon = application.type === "web" ? AppWindow : Server;
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span aria-hidden className="relative flex shrink-0">
        <Icon className={cn("size-4", look.tone)} />
        <StateDisc disc={look.disc} />
      </span>
      <span className="font-medium">{application.name}</span>
      <span className="text-xs text-muted-foreground">
        {look.short.toLowerCase()} · {countOf(group.rows.length, "workflow")}
      </span>
    </span>
  );
}

/** A count of the activity of a workflow: a pill in the colours of a status. */
const PILL =
  "inline-flex h-5 items-center rounded-full px-2 text-xs whitespace-nowrap tabular-nums underline-offset-4";
const RUNS = statusClass("running");
const FAILED = statusClass("failed");
const ZERO = "bg-muted text-muted-foreground";

/**
 * What it did in the last hours (P13 B of the big test, for a project before revision 8, which does
 * not count its runs hour by hour): its runs and its failures as two pills, each leading to them, and when it
 * last failed; « dans la requête » for a workflow that runs in the request that calls it.
 */
function Activity({ row, place }: { row: WorkflowRow; place: EnvironmentPlace }) {
  const { t } = useTranslation(["workflows", "common"]);
  if (row.inRequest) {
    return <span className="text-xs text-muted-foreground">{t("inRequest")}</span>;
  }
  if (!row.recent) {
    return <span className="text-muted-foreground">—</span>;
  }
  const { hours, runs, failed } = row.recent;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <Link
        {...runsLink(place, { workflow: row.slug })}
        aria-label={t("activity.runsOf", { count: runs, workflow: row.slug, hours })}
        className={cn(PILL, "hit-area hover:underline", runs > 0 ? [RUNS.tint, RUNS.text] : ZERO)}
      >
        {t("common:counts.run", { count: runs })}
      </Link>
      {failed > 0 ? (
        <>
          <Link
            {...runsLink(place, { workflow: row.slug, status: "failed" })}
            aria-label={t("activity.failuresOf", { count: failed, workflow: row.slug, hours })}
            className={cn(PILL, "hit-area hover:underline", FAILED.tint, FAILED.text)}
          >
            {t("activity.failures", { count: failed })}
          </Link>
          {row.lastFailedAt && (
            <span className="text-xs whitespace-nowrap text-muted-foreground">
              {t("latest")} <Time value={row.lastFailedAt} />
            </span>
          )}
        </>
      ) : (
        <span className={cn(PILL, ZERO)}>{t("activity.failures", { count: 0 })}</span>
      )}
    </span>
  );
}

/** The runs of the last 24 hours of the workflows of an environment, by the hour (revision 8). */
export interface WorkflowDays {
  /** Each workflow's runs by bucket; none for a workflow with no run in the window. */
  of: (slug: string) => { completed: number[]; failed: number[] } | undefined;
  /** How the buckets are named, and how many they are; empty while they are read. */
  labels: string[];
  /** The tallest bucket of any workflow: the bars of every row on one scale. */
  max: number;
  /** The read failed, with nothing to show. */
  failed: boolean;
}

/**
 * The runs of the last 24 hours of each workflow by the hour, for P13 A of the big test: one read
 * of the statistics, shared with the Monitoring and the dashboard. `undefined` for a project
 * before revision 8, which keeps its pills (P13 B).
 */
export function useWorkflowDays(
  place: EnvironmentPlace,
  health: EnvironmentHealth | undefined,
): WorkflowDays | undefined {
  const up = lastUpOf(health);
  const counted = up !== undefined && up.revision >= STATS_REVISION;
  const { day } = useRunsOfTheDay(place, counted);
  const labels = useBucketLabels(day.data);
  if (!counted) {
    return undefined;
  }
  const workflows = day.data?.workflows ?? [];
  return {
    of: (slug) => workflows.find((workflow) => workflow.slug === slug),
    labels,
    max: Math.max(
      0,
      ...workflows.flatMap((workflow) =>
        workflow.completed.map((n, index) => n + (workflow.failed[index] ?? 0)),
      ),
    ),
    failed: day.isError && !day.data,
  };
}

/**
 * What it did in the last 24 hours (P13 A of the big test): its runs by the hour, finished then
 * failed, on the scale of the whole page; then « 192 · 3 échecs », each a way to those runs, and
 * when it last ran, where no column says it (`lastRun`, the classes of that line).
 */
function DayActivity({
  row,
  place,
  days,
  lastRun = "",
}: {
  row: WorkflowRow;
  place: EnvironmentPlace;
  days: WorkflowDays;
  lastRun?: string;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  if (row.inRequest) {
    return <span className="text-xs text-muted-foreground">{t("inRequest")}</span>;
  }
  const series = days.of(row.slug);
  const zeros = days.labels.map(() => 0);
  const completed = series?.completed ?? zeros;
  const failed = series?.failed ?? zeros;
  const done = completed.reduce((sum, n) => sum + n, 0);
  const lost = failed.reduce((sum, n) => sum + n, 0);
  const recent = row.recent;
  const hours = recent?.hours ?? 24;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {/* Its place kept while the hours are read, and when they cannot be. */}
      <span className="flex h-5 w-24 shrink-0 items-end">
        {days.labels.length > 0 && (
          <MiniBars
            completed={completed}
            failed={failed}
            buckets={days.labels}
            max={days.max}
            label={t("activity.byHour", {
              workflow: row.slug,
              completed: t("common:runCounts.completed", { count: done }),
              failed: t("common:runCounts.failed", { count: lost }),
            })}
            className="h-5"
          />
        )}
      </span>
      {recent ? (
        <span className="text-xs whitespace-nowrap tabular-nums">
          {recent.runs > 0 ? (
            <Link
              {...runsLink(place, { workflow: row.slug, since: `${hours}h` })}
              aria-label={t("activity.runsOf", { count: recent.runs, workflow: row.slug, hours })}
              className={cn("hit-area", textLink)}
            >
              {formatCount(recent.runs)}
            </Link>
          ) : (
            <span className="text-muted-foreground">0</span>
          )}
          <span className="text-muted-foreground"> · </span>
          {recent.failed > 0 ? (
            <Link
              {...runsLink(place, { workflow: row.slug, status: "failed", since: `${hours}h` })}
              aria-label={t("activity.failuresOf", {
                count: recent.failed,
                workflow: row.slug,
                hours,
              })}
              className={cn("hit-area", textLink, "text-status-failed")}
            >
              {t("activity.failures", { count: recent.failed })}
            </Link>
          ) : (
            <span className="text-muted-foreground">{t("activity.failures", { count: 0 })}</span>
          )}
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
      {row.lastRunAt && (
        <span className={cn("text-xs whitespace-nowrap text-muted-foreground", lastRun)}>
          {t("lastRun")} <Time value={row.lastRunAt} />
        </span>
      )}
    </span>
  );
}

/** Its version, and how many more it has: which, on hover. */
function Version({ row }: { row: WorkflowRow }) {
  const { t } = useTranslation("workflows");
  const others = row.versions
    .filter((version) => version !== row.version)
    .map((version) => `v${version}`)
    .join(", ");
  return (
    <>
      v{row.version}
      {row.older > 0 && (
        <span
          title={t("otherVersions", { versions: others })}
          className="ml-1 cursor-help text-xs text-muted-foreground underline decoration-dotted underline-offset-2"
        >
          <span aria-hidden>+{row.older}</span>
          <span className="sr-only"> ({t("otherVersionsAside", { versions: others })})</span>
        </span>
      )}
    </>
  );
}

/** Where a row opens the file of its workflow in the editor: the project, the branch. */
export interface EditorPlace {
  project: string;
  /** The branch the environment runs, when the tool knows it; the default branch otherwise. */
  branch: string | undefined;
}

/** The icon that opens the file of a workflow in the editor, on the branch of the environment. */
function EditorLink({ row, editor }: { row: WorkflowRow; editor: EditorPlace }) {
  const { t } = useTranslation(["workflows", "common"]);
  return (
    <Link
      {...projectEditorLink(editor.project, { branch: editor.branch, workflow: row.slug })}
      aria-label={t("openInEditorOf", { workflow: row.slug })}
      title={t("common:actions.openInEditor")}
      className={cn(
        buttonVariants({ variant: "ghost", size: "icon-xs" }),
        "hit-area text-muted-foreground",
      )}
    >
      <CodeXml aria-hidden className="size-4" />
    </Link>
  );
}

/** Actif, En retard (and since when it should have resumed), Désactivé. */
function State({ row }: { row: WorkflowRow }) {
  const { t } = useTranslation("workflows");
  if (!row.enabled) {
    return <span className="text-muted-foreground">{t("state.disabled")}</span>;
  }
  if (row.late) {
    return (
      <span className="flex flex-col">
        <span className="text-status-waiting">{t("state.late")}</span>
        {row.late.oldest && (
          <span className="text-xs text-muted-foreground">
            {t("state.dueBack")} <Time value={row.late.oldest} />
          </span>
        )}
      </span>
    );
  }
  return <span className="text-status-completed">{t("state.active")}</span>;
}

/** The rows of a group by module, each named over its rows when there is more than the root. */
function modulesOf(rows: WorkflowRow[]) {
  const modules = filedBy(rows, (row) => row.module);
  return { modules, named: modules.some((filed) => filed.key !== null) };
}

/**
 * A table from 48rem of the page, a group of rows per application; its version and its last run
 * from 64rem, where the page has the room.
 */
function WorkflowsTable({
  groups,
  place,
  heads,
  editor,
  days,
}: {
  groups: WorkflowGroup[];
  place: EnvironmentPlace;
  heads: GroupHeads | undefined;
  editor: EditorPlace | undefined;
  days: WorkflowDays | undefined;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  const wide = "hidden @5xl/page:table-cell";
  const columns = editor ? 7 : 6;
  return (
    <div className="hidden min-w-0 overflow-x-auto rounded-xl border @3xl/page:block">
      <table aria-label={t("common:nav.workflows")} className="w-full text-sm">
        <thead className="text-left text-xs whitespace-nowrap text-muted-foreground">
          <tr className="border-b">
            <th scope="col" className="px-4 py-2 font-medium">
              {t("common:words.workflow")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {t("columns.trigger")}
            </th>
            <th scope="col" className={cn("px-3 py-2 font-medium", wide)}>
              {t("columns.version")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {t("columns.activity")}
            </th>
            <th scope="col" className={cn("px-3 py-2 font-medium", wide)}>
              {t("columns.lastRun")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {t("common:fields.state")}
            </th>
            {editor && (
              <th scope="col" className="w-0 px-3 py-2">
                <span className="sr-only">{t("common:nav.editor")}</span>
              </th>
            )}
          </tr>
        </thead>
        {groups.map((group) => {
          const { modules, named } = modulesOf(group.rows);
          return (
            <tbody key={group.application?.id ?? "rest"}>
              {heads && (
                <tr className="border-b bg-muted/30">
                  <th
                    scope="colgroup"
                    colSpan={columns}
                    className="px-4 py-2 text-left font-normal"
                  >
                    <GroupHead group={group} heads={heads} />
                  </th>
                </tr>
              )}
              {modules.map(({ key: module, items }) => (
                <Fragment key={module ?? ""}>
                  {named && (
                    <tr className="border-b">
                      <th
                        scope="colgroup"
                        colSpan={columns}
                        className="px-4 pt-3 pb-1 text-left font-mono text-xs font-normal text-muted-foreground"
                      >
                        {module ?? "racine"}
                      </th>
                    </tr>
                  )}
                  {items.map((row) => (
                    <tr key={row.slug} className="border-b last:border-0 hover:bg-row-hover">
                      <th scope="row" className="min-w-44 px-4 py-2 text-left font-normal">
                        <Link
                          {...workflowLink(place, row.slug)}
                          className={cn("hit-area font-mono text-[0.8rem]", textLink)}
                        >
                          {row.slug}
                        </Link>
                        {row.name !== row.slug && (
                          <div className="text-xs text-muted-foreground">{row.name}</div>
                        )}
                      </th>
                      <td className="px-3 py-2 text-muted-foreground">{row.trigger}</td>
                      <td className={cn("px-3 py-2 font-mono whitespace-nowrap", wide)}>
                        <Version row={row} />
                      </td>
                      <td className="px-3 py-2">
                        {days ? (
                          // The column of the last run shows from 64rem: under it, the cell says it.
                          <DayActivity
                            row={row}
                            place={place}
                            days={days}
                            lastRun="@5xl/page:hidden"
                          />
                        ) : (
                          <Activity row={row} place={place} />
                        )}
                      </td>
                      <td className={cn("px-3 py-2 whitespace-nowrap text-muted-foreground", wide)}>
                        {row.inRequest ? (
                          "—"
                        ) : row.lastRunAt === undefined ? (
                          "—"
                        ) : (
                          <Time value={row.lastRunAt} />
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <State row={row} />
                      </td>
                      {editor && (
                        <td className="px-3 py-2 text-right">
                          <EditorLink row={row} editor={editor} />
                        </td>
                      )}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

/** On a phone: a card a workflow, under the name of its application when `headed`. */
function WorkflowCards({
  groups,
  place,
  headed,
  editor,
  days,
}: {
  groups: WorkflowGroup[];
  place: EnvironmentPlace;
  headed: boolean;
  editor: EditorPlace | undefined;
  days: WorkflowDays | undefined;
}) {
  const { t } = useTranslation("workflows");
  return (
    <div className="flex flex-col gap-4 @3xl/page:hidden">
      {groups.map((group) => {
        const { modules, named } = modulesOf(group.rows);
        return (
          <section
            key={group.application?.id ?? "rest"}
            aria-label={group.application?.name ?? t("outside")}
            className="flex flex-col gap-2"
          >
            {headed && (
              <h2 className="text-sm font-medium">{group.application?.name ?? t("outside")}</h2>
            )}
            <ul className="flex flex-col gap-2">
              {modules.map(({ key: module, items }) => (
                <Fragment key={module ?? ""}>
                  {named && (
                    <li aria-hidden className="px-1 pt-1 font-mono text-xs text-muted-foreground">
                      {module ?? "racine"}
                    </li>
                  )}
                  {items.map((row) => (
                    <li
                      key={row.slug}
                      className="flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-3 text-xs text-muted-foreground"
                    >
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <Link
                          {...workflowLink(place, row.slug)}
                          className={cn(
                            "hit-area font-mono text-[0.8rem] font-medium wrap-anywhere",
                            sentenceLink,
                          )}
                        >
                          {row.slug}
                        </Link>
                        <span className="font-mono">
                          <Version row={row} />
                        </span>
                        <span className="ml-auto">
                          <State row={row} />
                        </span>
                        {editor && <EditorLink row={row} editor={editor} />}
                      </span>
                      {row.name !== row.slug && <span>{row.name}</span>}
                      <span>{row.trigger}</span>
                      {days ? (
                        <DayActivity row={row} place={place} days={days} />
                      ) : (
                        <Activity row={row} place={place} />
                      )}
                    </li>
                  ))}
                </Fragment>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
