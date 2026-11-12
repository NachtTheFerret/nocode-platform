import { RUN_STATUSES, runStatusSchema } from "@repo/schemas";
import type { ReactNode } from "react";

import type { AdminRunFacets } from "#src/api/generated/api.schemas";
import { FacetMenu } from "#src/components/facet-menu";
import { FilterMenu } from "#src/components/filter-menu";
import { PageHeading } from "#src/components/page-heading";
import { QueryBar } from "#src/components/runs/query-bar";
import { ViewsMenu } from "#src/components/runs/views-menu";
import { RunStatusIcon } from "#src/components/status";
import { Button } from "#src/components/ui/button";
import { countOf } from "#src/lib/format";
import {
  isFiltered,
  needsRevision3,
  ORDER_SAID,
  type RunOrder,
  type RunQuery,
} from "#src/lib/run-query";
import { RUN_STATUS } from "#src/lib/runs";

/**
 * The statuses a project filters on today. `paused` comes with the actions on runs (conception,
 * phase 3, step 3): a project before them answers 400 to `status=paused`.
 */
const FILTERED_STATUSES = RUN_STATUSES.filter((status) => status !== "paused");

const STATUS_OPTIONS = FILTERED_STATUSES.map((status) => ({
  value: status,
  label: RUN_STATUS[status].label,
  icon: <RunStatusIcon status={status} className="size-3.5" />,
}));

const PERIODS = [
  { value: "1h", label: "1 h" },
  { value: "24h", label: "24 h" },
  { value: "7j", label: "7 jours" },
  { value: "30j", label: "30 jours" },
];

const DURATIONS = [
  { value: "<1s", label: "moins d'1 s" },
  { value: ">1s", label: "plus d'1 s" },
  { value: ">10s", label: "plus de 10 s" },
  { value: ">1m", label: "plus d'1 min" },
];

const ORDERS: { value: RunOrder; label: string }[] = [
  { value: "oldest", label: "ancien" },
  { value: "longest", label: "long" },
  { value: "shortest", label: "court" },
];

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
  /** The project reads revision 3. */
  full: boolean;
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
  const set = (change: Partial<RunQuery>) => onQuery({ ...query, ...change });
  const counted = (options: { value: string; label: string }[], counts?: Record<string, number>) =>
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
          <PageHeading className="mr-2">Runs</PageHeading>
          {aside && <div className="ml-auto">{aside}</div>}
        </div>
        <QueryBar query={query} workflows={workflows.slugs} onApply={onQuery} />
        <ViewsMenu projectId={projectId} query={query} onApply={onQuery} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {full ? (
          <>
            <FacetMenu
              label="Statut"
              values={valuesOf(query.status)}
              options={counted(STATUS_OPTIONS, facets?.status)}
              onChange={(values) => set({ status: values.join(",") || undefined })}
            />
            <FacetMenu
              label="Workflow"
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
              label="Période"
              empty="toute"
              values={query.since ? [query.since] : []}
              options={PERIODS}
              onChange={([since]) => set({ since })}
            />
            <FacetMenu
              single
              label="Durée"
              empty="toute"
              values={query.duration ? [query.duration] : []}
              options={DURATIONS}
              onChange={([duration]) => set({ duration })}
            />
            {versions.length > 1 && (
              <FacetMenu
                single
                label="Version"
                empty="toutes"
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
              label="Tri"
              empty="récent"
              values={query.sort ? [query.sort] : []}
              options={ORDERS}
              onChange={([sort]) => set({ sort: sort as RunOrder | undefined })}
            />
          </>
        ) : (
          <>
            <FilterMenu
              label="Workflow"
              value={valuesOf(query.workflow)[0]}
              onChange={(workflow) => set({ workflow })}
              state={workflows.state}
              options={workflows.slugs.map((slug) => ({ value: slug, label: slug }))}
            />
            <FilterMenu
              label="Statut"
              value={valuesOf(query.status)[0]}
              onChange={(status) => set({ status: runStatusSchema.safeParse(status).data })}
              options={STATUS_OPTIONS}
            />
          </>
        )}
        {isFiltered(query) && (
          <Button variant="ghost" size="sm" onClick={() => onQuery({})}>
            Tout effacer
          </Button>
        )}
        {/* The order is said once, by the header of « Démarré »: the sentence keeps it for a screen
            reader, and shows it where there is room. */}
        <span
          role="status"
          className="text-xs whitespace-nowrap text-muted-foreground max-md:basis-full md:ml-auto"
        >
          {count === "loading" ? (
            "Chargement…"
          ) : count === undefined ? null : (
            <>
              {countOf(count, "run")} sur cette page
              <span className="sr-only 2xl:not-sr-only">
                , {ORDER_SAID[query.sort ?? "recent"]}
              </span>
            </>
          )}
        </span>
      </div>
      {!full && needsRevision3(query) && (
        <p className="rounded-md bg-status-waiting/12 px-3 py-2 text-sm">
          Ce projet sert la révision {revision ?? "?"} de l'API d'administration : il ne filtre que
          par un workflow et un statut. Régénérez-le pour les autres conditions.
        </p>
      )}
    </div>
  );
}
