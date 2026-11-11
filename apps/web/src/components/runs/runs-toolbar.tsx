import { RUN_STATUSES, type RunStatus, runStatusSchema } from "@repo/schemas";
import type { ReactNode } from "react";

import { FilterMenu } from "#src/components/filter-menu";
import { PageHeading } from "#src/components/page-heading";
import { RunStatusIcon } from "#src/components/status";
import { Button } from "#src/components/ui/button";
import { countOf } from "#src/lib/format";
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

export interface RunsFilters {
  workflow?: string | undefined;
  status?: RunStatus | undefined;
}

/**
 * The heading of the list, its filters as chips, and how many runs the page holds. On a phone, on
 * three lines: the heading with `aside` (the live mode), the chips, the count; on one line from a
 * tablet, the count at its end.
 */
export function RunsToolbar({
  filters,
  workflows,
  onFilter,
  count,
  aside,
}: {
  filters: RunsFilters;
  /** The slugs of the workflows of the environment, or why there are none yet. */
  workflows: { slugs: string[]; state: "ready" | "loading" | "error" };
  onFilter: (change: RunsFilters) => void;
  /** The runs of the page shown; « loading » while another page loads; nothing before the first. */
  count?: number | "loading" | undefined;
  aside?: ReactNode;
}) {
  const filtered = filters.workflow !== undefined || filters.status !== undefined;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* At the top of the line, as the heading of every page: a chip of 46 px on a touch screen
          (its border around a target of 44 px) would set it a pixel lower. */}
      <div className="flex items-center gap-2 self-start max-md:basis-full">
        <PageHeading className="mr-2">Runs</PageHeading>
        {aside && <div className="ml-auto">{aside}</div>}
      </div>
      <FilterMenu
        label="Workflow"
        value={filters.workflow}
        onChange={(workflow) => onFilter({ workflow })}
        state={workflows.state}
        options={workflows.slugs.map((slug) => ({ value: slug, label: slug }))}
      />
      <FilterMenu
        label="Statut"
        value={filters.status}
        onChange={(status) => onFilter({ status: runStatusSchema.safeParse(status).data })}
        options={STATUS_OPTIONS}
      />
      {filtered && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onFilter({ workflow: undefined, status: undefined })}
        >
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
            <span className="sr-only 2xl:not-sr-only">, du plus récent au plus ancien</span>
          </>
        )}
      </span>
    </div>
  );
}
