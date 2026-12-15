import { useListEnvironmentWorkflows } from "#src/api/generated/api";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { upOf } from "#src/lib/environment";
import type { EnvironmentPlace } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { isFinal } from "#src/lib/runs";

/**
 * The version of a run among those of its workflow, as the database of its environment has them
 * (ADR 0022), read with the other pages of the environment: the current one, and whether the code
 * of the run's own is in no process any more (revision 14) while it still needs it. A run asleep
 * or waiting only says it is blocked once it wakes, which may be in days (test of 2026-12-15,
 * K22).
 */
export function useRunVersion(
  place: EnvironmentPlace,
  run: { workflow: string; version: number; status: string } | undefined,
) {
  const health = useEnvironmentHealth(place);
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: { ...environmentQuery, enabled: run !== undefined && upOf(health) !== undefined },
  });
  const workflow = workflows.data?.workflows.find((found) => found.slug === run?.workflow);
  const version = workflow?.versions.find((found) => found.version === run?.version);
  return {
    current: workflow?.currentVersion,
    absent: run !== undefined && !isFinal(run.status) && version?.status === "retired",
  };
}
