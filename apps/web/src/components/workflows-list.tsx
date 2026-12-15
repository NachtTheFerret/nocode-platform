import { Link } from "@tanstack/react-router";
import { Activity as ActivityIcon, AppWindow, CodeXml, Server } from "lucide-react";
import { Fragment, useId } from "react";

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
import { byGroup, filedBy } from "#src/lib/application-groups";
import { useRunsOfTheDay } from "#src/lib/day-stats";
import { lastUpOf, staleHealth, unverified, upOf } from "#src/lib/environment";
import { countOf, formatCount } from "#src/lib/format";
import { type EnvironmentPlace, projectEditorLink, runsLink, workflowLink } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { cn } from "#src/lib/utils";
import {
  parseWorkflowQuery,
  STATE_WORDS,
  type WorkflowState,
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

const FILTERS: { value: WorkflowFilter; label: string }[] = [
  { value: "all", label: "Tous" },
  { value: "failing", label: "Avec des échecs" },
  { value: "late", label: "En retard" },
  { value: "disabled", label: "Désactivés" },
];

/** The group of the workflows of the database that no description claims. */
const OUTSIDE = "Hors des applications déclarées";

/**
 * The words of the bar of the page: an application, by its identifier (its name beside it), a
 * state, and the words of a slug or a name.
 */
function workflowBar(applications: { slug: string; name: string }[]): BarLanguage<WorkflowsSearch> {
  return {
    keys: [
      { word: "application", icon: AppWindow, hint: "Application qui le décrit" },
      { word: "état", icon: ActivityIcon, hint: "Ce qu'il a fait" },
    ],
    values: (key) =>
      key === "application"
        ? applications.map((application) => ({ word: application.slug, hint: application.name }))
        : FILTERS.filter((option) => option.value !== "all").map((option) => ({
            word: STATE_WORDS[option.value as WorkflowState],
            hint: option.label,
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
          <PageHeading className="mr-2">Workflows</PageHeading>
        </div>
        <QueryBar
          label="Chercher un workflow"
          placeholder="application:… état:en-retard, ou des mots du nom"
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
        <Loading>Vérification de l'environnement…</Loading>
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
            Aucune API n'est déployée dans {environment.name}.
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
            Aucune API ne répond dans {environment.name} : ses workflows ne se lisent pas.
          </LoadError>
        </>
      );
    }
    if (!workflows.data) {
      // Not read while the check fails: the check is what to try again.
      return workflows.isError ? (
        <LoadError onRetry={workflows.refetch}>Les workflows n'ont pas pu se lire.</LoadError>
      ) : health.isError ? (
        <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
      ) : (
        <Loading>Chargement des workflows…</Loading>
      );
    }
    if (plan.isPending) {
      return <Loading>Chargement des workflows…</Loading>;
    }

    return (
      <>
        {stale}
        <StaleNotice query={workflows}>
          Les workflows n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
        </StaleNotice>
        {plan.isError && !plan.data ? (
          <LoadError onRetry={plan.refetch}>
            Les descriptions des API n'ont pas pu se lire : les workflows de la base sont montrés
            sans leur application, et leur déclencheur sans son détail.
          </LoadError>
        ) : (
          !described && (
            <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
              Les API de {environment.name} ne décrivent pas leurs workflows : régénérez le projet
              pour la révision 2 de l'API d'administration, et voir à quelle application chacun
              appartient et ce qui le déclenche.
            </p>
          )
        )}
        {/* The menus of the conditions: they and the chips of the bar say the same query. */}
        <div className="flex flex-wrap items-center gap-2">
          {(described || search.app !== undefined) && (
            <label className="flex items-center gap-2 text-sm">
              <span className="sr-only">Application</span>
              <Select
                value={search.app ?? ""}
                onChange={(event) => onSearch({ app: event.target.value || undefined })}
              >
                <option value="">Toutes les applications</option>
                {unlisted !== undefined && (
                  <option value={unlisted}>
                    {unlistedName
                      ? `${unlistedName} (aucun workflow décrit)`
                      : `${unlisted} (aucune application de ce nom)`}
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
            label="Quels workflows"
            value={filter}
            options={FILTERS.map((option) => ({
              value: option.value,
              label: `${option.label} ${all.filter(keepsRow[option.value]).length}`,
            }))}
            onChange={(value) => onSearch({ show: value === "all" ? undefined : value })}
          />
        </div>
        <p id={`${id}-count`} role="status" className="sr-only">
          {countOf(count, "workflow affiché", "workflows affichés")}
        </p>
        <DaysUnread days={days} />
        {all.length === 0 && starting ? (
          // What answers while Dev deploys is the version before, or none: the list is not there
          // yet, which « Aucun workflow » would deny (test of 2026-12-13, J18).
          <Loading>{startingWords(starting)}</Loading>
        ) : all.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Aucun workflow dans {environment.name}.
            {environment.deployedByTool &&
              " Un workflow créé dans l'éditeur y arrive une fois commité, au déploiement qui suit."}
          </p>
        ) : count === 0 ? (
          <p className="text-sm text-muted-foreground">Aucun workflow ne répond à ces filtres.</p>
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
  if (!days?.failed) {
    return null;
  }
  return (
    <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
      Les runs par heure n'ont pas pu se lire : chaque workflow montre ses comptes sans eux.
    </p>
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
  if (!group.application) {
    return <span className="font-medium">{OUTSIDE}</span>;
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
  if (row.inRequest) {
    return <span className="text-xs text-muted-foreground">dans la requête</span>;
  }
  if (!row.recent) {
    return <span className="text-muted-foreground">—</span>;
  }
  const { hours, runs, failed } = row.recent;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <Link
        {...runsLink(place, { workflow: row.slug })}
        aria-label={`${countOf(runs, "run")} de ${row.slug} en ${hours} h`}
        className={cn(PILL, "hit-area hover:underline", runs > 0 ? [RUNS.tint, RUNS.text] : ZERO)}
      >
        {countOf(runs, "run")}
      </Link>
      {failed > 0 ? (
        <>
          <Link
            {...runsLink(place, { workflow: row.slug, status: "failed" })}
            aria-label={`${countOf(failed, "échec")} de ${row.slug} en ${hours} h`}
            className={cn(PILL, "hit-area hover:underline", FAILED.tint, FAILED.text)}
          >
            {countOf(failed, "échec")}
          </Link>
          {row.lastFailedAt && (
            <span className="text-xs whitespace-nowrap text-muted-foreground">
              dernier <Time value={row.lastFailedAt} />
            </span>
          )}
        </>
      ) : (
        <span className={cn(PILL, ZERO)}>0 échec</span>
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
  if (row.inRequest) {
    return <span className="text-xs text-muted-foreground">dans la requête</span>;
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
            label={`Runs de ${row.slug} par heure sur 24 h : ${countOf(done, "terminé", "terminés")}, ${countOf(lost, "échoué", "échoués")}.`}
            className="h-5"
          />
        )}
      </span>
      {recent ? (
        <span className="text-xs whitespace-nowrap tabular-nums">
          {recent.runs > 0 ? (
            <Link
              {...runsLink(place, { workflow: row.slug, since: `${hours}h` })}
              aria-label={`${countOf(recent.runs, "run")} de ${row.slug} en ${hours} h`}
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
              aria-label={`${countOf(recent.failed, "échec")} de ${row.slug} en ${hours} h`}
              className={cn("hit-area", textLink, "text-status-failed")}
            >
              {countOf(recent.failed, "échec")}
            </Link>
          ) : (
            <span className="text-muted-foreground">0 échec</span>
          )}
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
      {row.lastRunAt && (
        <span className={cn("text-xs whitespace-nowrap text-muted-foreground", lastRun)}>
          dernier run <Time value={row.lastRunAt} />
        </span>
      )}
    </span>
  );
}

/** Its version, and how many more it has: which, on hover. */
function Version({ row }: { row: WorkflowRow }) {
  const others = row.versions
    .filter((version) => version !== row.version)
    .map((version) => `v${version}`)
    .join(", ");
  return (
    <>
      v{row.version}
      {row.older > 0 && (
        <span
          title={`Autres versions : ${others}`}
          className="ml-1 cursor-help text-xs text-muted-foreground underline decoration-dotted underline-offset-2"
        >
          <span aria-hidden>+{row.older}</span>
          <span className="sr-only"> (autres versions : {others})</span>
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
  return (
    <Link
      {...projectEditorLink(editor.project, { branch: editor.branch, workflow: row.slug })}
      aria-label={`Ouvrir ${row.slug} dans l'éditeur`}
      title="Ouvrir dans l'éditeur"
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
  if (!row.enabled) {
    return <span className="text-muted-foreground">Désactivé</span>;
  }
  if (row.late) {
    return (
      <span className="flex flex-col">
        <span className="text-status-waiting">En retard</span>
        {row.late.oldest && (
          <span className="text-xs text-muted-foreground">
            aurait dû reprendre <Time value={row.late.oldest} />
          </span>
        )}
      </span>
    );
  }
  return <span className="text-status-completed">Actif</span>;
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
  const wide = "hidden @5xl/page:table-cell";
  const columns = editor ? 7 : 6;
  return (
    <div className="hidden min-w-0 overflow-x-auto rounded-xl border @3xl/page:block">
      <table aria-label="Workflows" className="w-full text-sm">
        <thead className="text-left text-xs whitespace-nowrap text-muted-foreground">
          <tr className="border-b">
            <th scope="col" className="px-4 py-2 font-medium">
              Workflow
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Déclencheur
            </th>
            <th scope="col" className={cn("px-3 py-2 font-medium", wide)}>
              Version
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Activité 24 h
            </th>
            <th scope="col" className={cn("px-3 py-2 font-medium", wide)}>
              Dernier run
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              État
            </th>
            {editor && (
              <th scope="col" className="w-0 px-3 py-2">
                <span className="sr-only">Éditeur</span>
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
  return (
    <div className="flex flex-col gap-4 @3xl/page:hidden">
      {groups.map((group) => {
        const { modules, named } = modulesOf(group.rows);
        return (
          <section
            key={group.application?.id ?? "rest"}
            aria-label={group.application?.name ?? OUTSIDE}
            className="flex flex-col gap-2"
          >
            {headed && (
              <h2 className="text-sm font-medium">{group.application?.name ?? OUTSIDE}</h2>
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
