import { keepPreviousData } from "@tanstack/react-query";

import { useReadEnvironmentRun, useReadEnvironmentStep } from "#src/api/generated/api";
import { POLL_MS } from "#src/lib/polling";
import { isClientError, isFinal, isMoving, retryUnlessEnvironment } from "#src/lib/runs";

// The reads of a run and of its steps, with the one rule of how often each is read again: the page
// of the run and the side pane of the list share them (and their cache), so they never disagree.

/**
 * A run, read again every 2 s until it is finished. A finished run never changes: chosen again, or
 * the tab back in front, it is not read again. A run the platform refused (a 4xx: one the
 * environment does not have, a malformed id) is not asked again: it would not come. The id of a
 * link is a segment of the path: one that holds an encoded `/` (`..%2Fworkflows`) would read
 * another path.
 */
export function useRun(projectId: string, environmentId: string, runId: string) {
  return useReadEnvironmentRun(projectId, environmentId, encodeURIComponent(runId), {
    query: {
      // Not before the list of the projects gives the ids of the address's identifiers.
      enabled: projectId !== "" && environmentId !== "",
      retry: retryUnlessEnvironment,
      staleTime: (query) => (query.state.data && isFinal(query.state.data.status) ? Infinity : 0),
      refetchInterval: (query) =>
        (query.state.data && isFinal(query.state.data.status)) || isClientError(query.state.error)
          ? false
          : POLL_MS.run,
    },
  });
}

/**
 * A step of a run, as its summary in the run says it is. One that moves is read again with its
 * run, and once more after: the read that finds it ended may come before that of the run, which
 * then reads it no more. A step of a finished run, read as its summary says it is, never changes:
 * chosen again, it is not read again. While another step of the same run loads, the one shown
 * stays (dimmed by the page, `isPlaceholderData`): the page keeps its height instead of collapsing
 * to a line.
 */
export function useStep(
  ids: { projectId: string; environmentId: string; runId: string },
  stepKey: string,
  summary: { status: string } | undefined,
  runStatus: string,
) {
  const moving = summary !== undefined && isMoving(summary.status) && !isFinal(runStatus);
  // The run and the key are segments of the path: an emission's `#1` would be cut off as a
  // fragment, and a `/` or a `?` would read another path.
  const step = useReadEnvironmentStep(
    ids.projectId,
    ids.environmentId,
    encodeURIComponent(ids.runId),
    encodeURIComponent(stepKey),
    {
      query: {
        enabled: ids.projectId !== "" && ids.environmentId !== "",
        retry: retryUnlessEnvironment,
        placeholderData: keepPreviousData,
        staleTime: (query) =>
          isFinal(runStatus) && summary !== undefined && query.state.data?.status === summary.status
            ? Infinity
            : 0,
        refetchInterval: (query) =>
          moving ||
          (summary !== undefined &&
            query.state.data !== undefined &&
            query.state.data.status !== summary.status)
            ? POLL_MS.run
            : false,
      },
    },
  );
  return { step, moving };
}
