import { Link } from "@tanstack/react-router";
import { CircleX } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useListEnvironmentRuns } from "#src/api/generated/api";
import type { AdminRuns, AdminRunsRunsItem } from "#src/api/generated/api.schemas";
import { StaleNotice } from "#src/components/load-state";
import type { UpState } from "#src/components/overview/tiles";
import { Panel, PanelQuery } from "#src/components/panel";
import { RunStatusIcon } from "#src/components/status";
import { Time } from "#src/components/time";
import { type EnvironmentPlace, runLink } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { useRun } from "#src/lib/run-queries";
import { failureIn } from "#src/lib/runs";

/**
 * The failures listed: the last ones, not a history (P5 B of the big test). A project from revision 8
 * of the admin API groups them instead, in the charts (P5 A).
 */
const LIMIT = 10;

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
 * The last failed runs, read as often as the tiles: a failure they count is listed. One a line:
 * its workflow, the step where it failed, its error cut to the line (the whole of it on hover and
 * on its page), when it failed.
 */
export function RecentFailures({ ids, state }: { ids: EnvironmentPlace; state: UpState }) {
  const { t } = useTranslation("dashboard");
  const runs = useListEnvironmentRuns(
    ids.projectId,
    ids.environmentId,
    { status: "failed", limit: LIMIT },
    { query: environmentQuery },
  );
  return (
    <Panel title={t("recent.title")} icon={CircleX}>
      <StaleNotice query={runs} className="px-4 pt-3">
        {t("recent.stale")}
      </StaleNotice>
      <PanelQuery query={runs} loading={t("recent.loading")} ghost={ghostOf(state)}>
        {(data) =>
          data.runs.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t("recent.none")}</p>
          ) : (
            <ul className="[&>li+li]:border-t">
              {data.runs.map((run) => (
                <FailureLine key={run.id} ids={ids} run={run} />
              ))}
            </ul>
          )
        }
      </PanelQuery>
    </Panel>
  );
}

/**
 * A failure: the list of the runs does not say where a run failed, its own read does. A failed
 * run never changes: it is read once, and that read is the one its page shows. Until it comes, or
 * if it does not, the line says the workflow and the time alone. A line on a wide page; on a
 * narrow one, the error goes under the workflow.
 */
function FailureLine({ ids, run }: { ids: EnvironmentPlace; run: AdminRunsRunsItem }) {
  const { t } = useTranslation(["dashboard", "common"]);
  // The lines drawn while the list loads have no run to read.
  const ghost = run.id.startsWith("ghost-");
  const detail = useRun(ghost ? "" : ids.projectId, ids.environmentId, run.id);
  const { step, message } = detail.data ? failureIn(detail.data) : {};
  return (
    <li className="@container min-w-0">
      <Link
        {...runLink({ ...ids, runId: run.id })}
        className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm outline-none hover:bg-row-hover focus-visible:inset-ring-2 focus-visible:inset-ring-ring active:bg-row-focus pointer-coarse:min-h-11"
      >
        <RunStatusIcon status={run.status} className="self-center" />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          <span className="font-mono text-[0.8rem] wrap-anywhere">{run.workflow}</span>
          {step && (
            <span className="font-mono text-xs wrap-anywhere text-muted-foreground">
              <span aria-hidden>› </span>
              <span className="sr-only">{t("recent.atStep")} </span>
              {step.key}
            </span>
          )}
          {/* Out of the error's box, which holds the error alone (and its title). */}
          {message && <span className="sr-only">{t("common:afterLabel", { text: "" })}</span>}
        </span>
        {/* Last on its own line while the row is narrow, past the icon; between the workflow and
            the time when it is wide, cut to the room it has. */}
        <span
          className="order-last min-w-0 basis-full truncate pl-7 text-muted-foreground @2xl:order-none @2xl:flex-1 @2xl:basis-0 @2xl:pl-0"
          title={message}
        >
          {/* While the run is read, a line of text all the same: the row is as tall, and sits on
              the same baseline, as once its error comes. The list does not move under the viewer
              as each error comes. */}
          {message ?? <span aria-hidden>{"\u200b"}</span>}
        </span>
        <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground">
          <Time value={run.finishedAt ?? run.createdAt} />
        </span>
      </Link>
    </li>
  );
}
