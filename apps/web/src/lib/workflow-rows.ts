import type {
  AdminWorkflows,
  Application,
  EnvironmentHealth,
  EnvironmentPlan,
} from "#src/api/generated/api.schemas";
import { i18n } from "#src/i18n/i18n";
import { lastUpOf } from "#src/lib/environment";

/** What starts a version of a workflow, as its description gives it. */
export interface Trigger {
  type: string;
  method?: string | undefined;
  path?: string | undefined;
  event?: string | undefined;
}

/** A workflow as the description of an API gives it. */
export type DescribedWorkflow = NonNullable<
  EnvironmentPlan["applications"][number]["plan"]
>["workflows"][number];

/** A workflow as the database of the environment gives it. */
export type ReadWorkflow = AdminWorkflows["workflows"][number];

/** Its current version, as its description gives it: the one it names, else its last one. */
export function currentVersionOf(workflow: DescribedWorkflow) {
  return (
    workflow.versions.find((version) => version.version === workflow.version) ??
    workflow.versions.at(-1)
  );
}

/** The route that starts a version called over HTTP: its method and its path. */
export function httpTriggerOf(version: { trigger: Trigger } | undefined) {
  const trigger = version?.trigger;
  return trigger?.type === "http" && trigger.method && trigger.path
    ? { method: trigger.method, path: trigger.path }
    : undefined;
}

/** What starts its current version, as the database gives it: a kind, « http », « event »… */
export function currentReadTriggerOf(workflow: ReadWorkflow | undefined) {
  return workflow?.versions.find((version) => version.version === workflow.currentVersion)?.trigger;
}

/** A trigger in words: « Appel HTTP POST /orders », « Événement order.created ». */
export function triggerText(trigger: Trigger | string | undefined) {
  const type = typeof trigger === "string" ? trigger : trigger?.type;
  const detail = typeof trigger === "string" ? undefined : trigger;
  switch (type) {
    case "http":
      return detail?.method && detail.path
        ? i18n.t("workflows:triggers.httpRoute", { method: detail.method, path: detail.path })
        : i18n.t("workflows:triggers.http");
    case "event":
      return detail?.event
        ? i18n.t("workflows:triggers.eventNamed", { event: detail.event })
        : i18n.t("workflows:triggers.event");
    case "cron":
      return i18n.t("workflows:triggers.cron");
    case "table":
      return i18n.t("workflows:triggers.table");
    case "discord":
      return i18n.t("workflows:triggers.discord");
    case undefined:
      return "—";
    default:
      return i18n.t("workflows:triggers.other");
  }
}

/** The numbers of versions, the newest first. */
const newestFirst = (versions: { version: number }[]) =>
  versions.map((item) => item.version).toSorted((a, b) => b - a);

/** A workflow of the environment, as a row of the page says it. */
export interface WorkflowRow {
  slug: string;
  name: string;
  /** The module of the definition it is filed in; none at the root, or when not described. */
  module: string | null;
  trigger: string;
  version: number;
  /** Versions besides the current one. */
  older: number;
  /** Its versions, the newest first. */
  versions: number[];
  /** Runs inside the request that triggers it: none to count. */
  inRequest: boolean;
  /** Its runs of the last hours, and those that failed; null when the reader does not count them. */
  recent: { hours: number; runs: number; failed: number } | null;
  lastRunAt: string | null | undefined;
  lastFailedAt: string | null | undefined;
  enabled: boolean;
  /** Late since `oldest`: a run that should have resumed. */
  late: { runs: number; oldest: string | null } | null;
}

export interface WorkflowGroup {
  /** The application whose description claims them; null for the rest. */
  application: Application | null;
  /** In the order of the chain; drawn by module (`filedBy`), the root first. */
  rows: WorkflowRow[];
}

/**
 * The order of the chain, in a group: each workflow called over HTTP (by slug), followed by those
 * its emissions wake (by slug, depth first, each once); then the others, by slug. Computed on the
 * whole list, never on a page of it.
 */
export function chainOrder<Row extends { slug: string }>(
  rows: Row[],
  starts: (row: Row) => boolean,
  wakes: (row: Row) => string[],
): Row[] {
  const bySlug = new Map(rows.map((row) => [row.slug, row]));
  const sorted = rows.toSorted((a, b) => a.slug.localeCompare(b.slug));
  const placed = new Set<string>();
  const out: Row[] = [];
  const visit = (row: Row) => {
    if (placed.has(row.slug)) {
      return;
    }
    placed.add(row.slug);
    out.push(row);
    for (const slug of wakes(row).toSorted((a, b) => a.localeCompare(b))) {
      const next = bySlug.get(slug);
      if (next) {
        visit(next);
      }
    }
  };
  for (const row of sorted.filter(starts)) {
    visit(row);
  }
  for (const row of sorted) {
    visit(row);
  }
  return out;
}

/**
 * The rows of the page: the workflows the descriptions of the APIs claim, each under the first
 * application declared that claims it, in the order of the chain; then those of the database no
 * description claims. Without any description (revision 1), one group of the workflows the reader
 * lists.
 */
export function workflowGroups({
  applications,
  plan,
  workflows,
  health,
}: {
  applications: Application[];
  plan: EnvironmentPlan | undefined;
  workflows: AdminWorkflows | undefined;
  health: EnvironmentHealth | undefined;
}): WorkflowGroup[] {
  const read = new Map((workflows?.workflows ?? []).map((item) => [item.slug, item]));
  const environment = lastUpOf(health);
  const late = new Map(
    (environment?.overdue?.workflows ?? []).map((item) => [item.slug, item] as const),
  );
  const factsOf = (slug: string) => {
    const item = read.get(slug);
    return {
      recent: item?.recent
        ? { hours: item.recent.hours, runs: item.recent.runs, failed: item.recent.failed }
        : null,
      lastRunAt: item?.lastRunAt,
      lastFailedAt: item?.lastFailedAt,
      enabled: item?.enabled ?? true,
      late: late.get(slug) ? { runs: late.get(slug)!.runs, oldest: late.get(slug)!.oldest } : null,
    };
  };
  const claimed = new Set<string>();
  const groups: WorkflowGroup[] = [];
  for (const application of applications) {
    const described = plan?.applications.find(
      (item) => item.applicationId === application.id,
    )?.plan;
    if (!described) {
      continue;
    }
    const rows = described.workflows
      .filter((workflow) => !claimed.has(workflow.slug))
      .map((workflow) => {
        claimed.add(workflow.slug);
        const current = currentVersionOf(workflow);
        return {
          slug: workflow.slug,
          row: {
            slug: workflow.slug,
            name: workflow.name,
            module: workflow.module ?? null,
            trigger: triggerText(current?.trigger),
            version: workflow.version,
            older: Math.max(0, workflow.versions.length - 1),
            versions: newestFirst(workflow.versions),
            inRequest: workflow.inRequest,
            ...factsOf(workflow.slug),
          } satisfies WorkflowRow,
          starts: current?.trigger.type === "http",
          event: current?.trigger.type === "event" ? current.trigger.event : undefined,
          emits: current?.emits ?? [],
        };
      });
    const byEvent = new Map<string, string[]>();
    for (const item of rows) {
      if (item.event) {
        byEvent.set(item.event, [...(byEvent.get(item.event) ?? []), item.row.slug]);
      }
    }
    const ordered = chainOrder(
      rows,
      (item) => item.starts,
      (item) => item.emits.flatMap((event) => byEvent.get(event) ?? []),
    );
    if (ordered.length > 0) {
      groups.push({ application, rows: ordered.map((item) => item.row) });
    }
  }
  const rest = (workflows?.workflows ?? [])
    .filter((item) => !claimed.has(item.slug))
    .toSorted((a, b) => a.slug.localeCompare(b.slug))
    .map((item): WorkflowRow => ({
      slug: item.slug,
      name: item.name,
      module: null,
      trigger: triggerText(currentReadTriggerOf(item)),
      version: item.currentVersion,
      older: Math.max(0, item.versions.length - 1),
      versions: newestFirst(item.versions),
      inRequest: false,
      ...factsOf(item.slug),
    }));
  if (rest.length > 0) {
    groups.push({ application: null, rows: rest });
  }
  return groups;
}

/** What a filter of the page keeps. */
export type WorkflowFilter = "all" | "failing" | "late" | "disabled";

export const keepsRow: Record<WorkflowFilter, (row: WorkflowRow) => boolean> = {
  all: () => true,
  failing: (row) => (row.recent?.failed ?? 0) > 0,
  late: (row) => row.late !== null,
  disabled: (row) => !row.enabled,
};
