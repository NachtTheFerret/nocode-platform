import type { AdminMeta, AdminWorkflows, EnvironmentState, RunStatus } from "@repo/schemas";

/**
 * What the home page says of an environment that answers: its runs by status over all its
 * workflows, and what happened lately, when every workflow tells it. `active`: the platform asked
 * for the active runs only.
 */
export function stateOf({
  meta,
  active,
  workflows,
}: {
  meta: AdminMeta;
  active: boolean;
  workflows: AdminWorkflows["workflows"];
}): EnvironmentState {
  const runs: Partial<Record<RunStatus, number>> = {};
  const recent = { hours: 24, runs: 0, failed: 0 };
  for (const workflow of workflows) {
    for (const [status, count] of Object.entries(workflow.runs) as [RunStatus, number][]) {
      runs[status] = (runs[status] ?? 0) + count;
    }
    if (workflow.recent) {
      recent.hours = workflow.recent.hours;
      recent.runs += workflow.recent.runs;
      recent.failed += workflow.recent.failed;
    }
  }
  // What the project answered, not what its meta promised: a project behind a proxy, or
  // redeployed in between, may answer otherwise.
  const counted = active && workflows.every((workflow) => workflow.counts === "active");
  return {
    state: "up",
    runs,
    counts: counted ? "active" : "all",
    recent: workflows.every((workflow) => workflow.recent) ? recent : null,
    workflows: workflows.length,
    revision: meta.revision,
  };
}
