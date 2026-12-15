import { RUN_ORDERS, runStatusSchema } from "@repo/schemas";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { AdminRunFacets } from "#src/api/generated/api.schemas";
import { FacetMenu, type FacetOption } from "#src/components/facet-menu";
import { PageHeading } from "#src/components/page-heading";
import { QueryBar } from "#src/components/query-bar";
import { runBar } from "#src/components/runs/run-bar";
import { ViewsMenu } from "#src/components/runs/views-menu";
import { RunStatusIcon } from "#src/components/status";
import { Button } from "#src/components/ui/button";
import { barWords } from "#src/lib/query-words";
import {
  durations,
  FILTERED_STATUSES,
  isFiltered,
  needsRevision3,
  ORDER_SAID,
  periods,
  type RunOrder,
  type RunQuery,
  spanKept,
} from "#src/lib/run-query";
import { runStatus } from "#src/lib/runs";

const statusOptions = () =>
  FILTERED_STATUSES.map((status) => ({
    value: status,
    label: runStatus(status).label,
    icon: <RunStatusIcon status={status} className="size-3.5" />,
  }));

/** The orders the facet offers: the default one, the most recent first, is its « Tous ». */
const orders = () =>
  RUN_ORDERS.filter((order) => order !== "recent").map((order) => ({
    value: order,
    label: barWords("runOrders")[order],
  }));

/** The values of a parameter with commas. */
const valuesOf = (value: string | undefined) => (value ? value.split(",") : []);

/**
 * The heading of the list, its query in words, its facets as chips, and how many runs the page
 * holds. A project of revision 3 filters by several statuses and workflows, a period, a duration,
 * a version, and sorts: each facet says how many runs choosing it gives. One before it filters by
 * one workflow and one status; the page says what else it does not read.
 */
export function RunsToolbar({
  projectId,
  query,
  full,
  revision,
  workflows,
  facets,
  onQuery,
  count,
  aside,
}: {
  /** The project its views are kept for. */
  projectId: string;
  query: RunQuery;
  /**
   * The project reads revision 3; undefined while its revision is not known: neither the filters
   * of one before it nor what it does not read are shown yet.
   */
  full: boolean | undefined;
  /** The revision its admin API serves, when known. */
  revision: number | undefined;
  /** The slugs of the workflows of the environment, or why there are none yet. */
  workflows: { slugs: string[]; state: "ready" | "loading" | "error" };
  /** How many runs each value would give (revision 3). */
  facets: AdminRunFacets | undefined;
  onQuery: (query: RunQuery) => void;
  /** The runs of the page shown; « loading » while another page loads; nothing before the first. */
  count?: number | "loading" | undefined;
  aside?: ReactNode;
}) {
  const { t } = useTranslation(["runs", "common"]);
  const set = (change: Partial<RunQuery>) => onQuery({ ...query, ...change });
  const counted = (options: readonly FacetOption[], counts?: Record<string, number>) =>
    options.map((option) => ({
      ...option,
      count: counts?.[option.value] ?? (counts ? 0 : undefined),
    }));
  const versions = Object.keys(facets?.version ?? {}).toSorted((a, b) => Number(b) - Number(a));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start gap-2">
        {/* At the top of the line, as the heading of every page. */}
        <div className="flex items-center gap-2 self-start max-md:basis-full">
          <PageHeading className="mr-2">{t("common:nav.runs")}</PageHeading>
          {aside && <div className="ml-auto">{aside}</div>}
        </div>
        <QueryBar
          label={t("toolbar.query")}
          placeholder={t("toolbar.queryHint")}
          language={runBar(workflows.slugs)}
          query={query}
          onApply={onQuery}
        />
        <ViewsMenu projectId={projectId} query={query} onApply={onQuery} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {full ? (
          <>
            <FacetMenu
              label={t("facets.status")}
              values={valuesOf(query.status)}
              options={counted(statusOptions(), facets?.status)}
              onChange={(values) => set({ status: values.join(",") || undefined })}
            />
            <FacetMenu
              label={t("common:words.workflow")}
              values={valuesOf(query.workflow)}
              state={workflows.state}
              options={counted(
                workflows.slugs.map((slug) => ({ value: slug, label: slug })),
                facets?.workflow,
              )}
              onChange={(values) => set({ workflow: values.join(",") || undefined })}
            />
            <FacetMenu
              single
              label={t("facets.period")}
              empty={t("facets.anyPeriod")}
              values={query.since ? [spanKept(query.since)] : []}
              options={periods()}
              onChange={([since]) => set({ since })}
            />
            <FacetMenu
              single
              label={t("facets.duration")}
              empty={t("facets.anyDuration")}
              values={query.duration ? [query.duration] : []}
              options={durations()}
              onChange={([duration]) => set({ duration })}
            />
            {versions.length > 1 && (
              <FacetMenu
                single
                label={t("facets.version")}
                empty={t("facets.allVersions")}
                values={query.version === undefined ? [] : [String(query.version)]}
                options={versions.map((version) => ({
                  value: version,
                  label: `v${version}`,
                  count: facets?.version[version],
                }))}
                onChange={([version]) => set({ version: version ? Number(version) : undefined })}
              />
            )}
            <FacetMenu
              single
              label={t("facets.sort")}
              empty={barWords("runOrders").recent}
              values={query.sort ? [query.sort] : []}
              options={orders()}
              onChange={([sort]) => set({ sort: sort as RunOrder | undefined })}
            />
          </>
        ) : (
          full === false && (
            <>
              <FacetMenu
                single
                label={t("common:words.workflow")}
                values={valuesOf(query.workflow).slice(0, 1)}
                state={workflows.state}
                options={workflows.slugs.map((slug) => ({ value: slug, label: slug }))}
                onChange={([workflow]) => set({ workflow })}
              />
              <FacetMenu
                single
                label={t("facets.status")}
                values={valuesOf(query.status).slice(0, 1)}
                options={statusOptions()}
                onChange={([status]) => set({ status: runStatusSchema.safeParse(status).data })}
              />
            </>
          )
        )}
        {isFiltered(query) && (
          <Button variant="ghost" size="sm" onClick={() => onQuery({})}>
            {t("toolbar.clear")}
          </Button>
        )}
        {/* The order is said once, by the header of « Démarré »: the sentence keeps it for a screen
            reader, and shows it where there is room. */}
        <span
          role="status"
          className="text-xs whitespace-nowrap text-muted-foreground max-md:basis-full md:ml-auto"
        >
          {count === "loading" ? (
            t("common:loading.default")
          ) : count === undefined ? null : (
            <>
              {t("toolbar.onPage", { count })}
              <span className="sr-only 2xl:not-sr-only">
                , {ORDER_SAID[query.sort ?? "recent"]}
              </span>
            </>
          )}
        </span>
      </div>
      {full === false && needsRevision3(query) && (
        <p className="rounded-md bg-status-waiting/12 px-3 py-2 text-sm">
          {t("toolbar.outdated", { revision: revision ?? "?" })}
        </p>
      )}
    </div>
  );
}
