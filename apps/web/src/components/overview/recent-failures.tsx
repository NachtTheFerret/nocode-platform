import { Link } from "@tanstack/react-router";
import { CircleX } from "lucide-react";

import { useListEnvironmentRuns } from "#src/api/generated/api";
import type { AdminRuns } from "#src/api/generated/api.schemas";
import { StaleNotice } from "#src/components/load-state";
import type { UpState } from "#src/components/overview/tiles";
import { Panel, PanelQuery } from "#src/components/panel";
import { RunStatusIcon } from "#src/components/status";
import { Elapsed, Time } from "#src/components/time";
import { type EnvironmentPlace, runLink } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";

/** The failures listed: the last ones, not a history. */
const LIMIT = 8;

/**
 * As many failures as the state lets the page expect: those it counted (of the last hours, there
 * may be older ones), one line when it counted none. The height of the panel while they load.
 */
function ghostOf(state: UpState): AdminRuns {
  const failed = state.recent ? state.recent.failed : (state.runs.failed ?? 0);
  return {
    runs: Array.from({ length: Math.max(1, Math.min(failed, LIMIT)) }, (_, index) => ({
      id: `ghost-${index}`,
      workflow: "workflow",
      version: 1,
      status: "failed",
      createdAt: null,
      finishedAt: null,
      wakeAt: null,
    })),
    next: null,
  };
}

/**
 * The last failed runs, read as often as the tiles: a failure they count is listed. Two columns
 * when the panel is wide (a run a line across 70rem is hard to follow to its date); a run on two
 * lines when its own box is narrow: the workflow, then when and how long, under it.
 */
export function RecentFailures({ ids, state }: { ids: EnvironmentPlace; state: UpState }) {
  const runs = useListEnvironmentRuns(
    ids.projectId,
    ids.environmentId,
    { status: "failed", limit: LIMIT },
    { query: environmentQuery },
  );
  return (
    <Panel title="Derniers échecs" icon={CircleX}>
      <StaleNotice query={runs} className="px-4 pt-3">
        Les échecs n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
      </StaleNotice>
      <PanelQuery query={runs} loading="Chargement des échecs…" ghost={ghostOf(state)}>
        {(data) =>
          data.runs.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">Aucun run échoué.</p>
          ) : (
            // A line between rows, and between the columns; none above the first row.
            <ul className="grid grid-cols-1 @3xl:grid-cols-2 [&>li+li]:border-t @3xl:[&>li:nth-child(2)]:border-t-0 @3xl:[&>li:nth-child(even)]:border-l">
              {data.runs.map((run) => (
                <li key={run.id} className="@container min-w-0">
                  <Link
                    {...runLink({ ...ids, runId: run.id })}
                    className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm outline-none hover:bg-row-hover focus-visible:inset-ring-2 focus-visible:inset-ring-ring active:bg-row-focus pointer-coarse:min-h-11"
                  >
                    <RunStatusIcon status={run.status} />
                    <span className="min-w-0 font-mono text-[0.8rem] wrap-anywhere">
                      {run.workflow}
                    </span>
                    <span className="text-xs text-muted-foreground">v{run.version}</span>
                    {/* Under the workflow (past its icon and the gap) while the row is narrow. */}
                    <span className="basis-full pl-7 text-xs whitespace-nowrap text-muted-foreground @md:ml-auto @md:basis-auto @md:pl-0">
                      <Time value={run.createdAt} /> ·{" "}
                      <Elapsed from={run.createdAt} to={run.finishedAt} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </PanelQuery>
    </Panel>
  );
}
