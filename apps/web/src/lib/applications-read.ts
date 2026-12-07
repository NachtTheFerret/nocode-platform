import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { getListProjectsQueryKey, useReadApplications } from "#src/api/generated/api";

/** How long a read of the folders `apps/*` stands before a page reads them again. */
const READ_AGAIN_MS = 30_000;

/**
 * The applications of a project, read again in the folders `apps/*` of its default branch
 * (ADR 0020) when a page of the project opens, then at most every 30 s as the window comes back:
 * a folder pushed meanwhile shows up by itself. A read that changed them has the list of the
 * projects, which every page reads them from, read again.
 */
export function useApplicationsRead(projectId: string | undefined) {
  const queryClient = useQueryClient();
  const read = useReadApplications(projectId ?? "", {
    query: { enabled: projectId !== undefined, retry: false, staleTime: READ_AGAIN_MS },
  });
  const changed = read.data?.changed === true;
  useEffect(() => {
    if (changed) void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
  }, [changed, read.dataUpdatedAt, queryClient]);
  return read;
}
