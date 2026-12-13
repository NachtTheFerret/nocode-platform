import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  getListEnvironmentWorkflowsQueryKey,
  getReadEnvironmentPlanQueryKey,
  useReadDev,
} from "#src/api/generated/api";
import { running } from "#src/components/checks-status";
import type { EnvironmentPlace } from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";

/**
 * The descriptions of the APIs of Dev, and its workflows, read again as soon as Dev runs another
 * commit. They are kept a minute, so a workflow committed and deployed stayed missing from the page
 * until it was reloaded (test of 2026-12-13). Dev is read as « Code déployé » reads it: every 2 s
 * while it deploys, at the pace of the environment otherwise. Another environment is deployed
 * outside the tool, which cannot tell when: its descriptions keep their minute.
 */
export function usePlanFollowsDev(
  place: EnvironmentPlace,
  environment: { deployedByTool: boolean },
) {
  const queryClient = useQueryClient();
  const { projectId, environmentId } = place;
  const dev = useReadDev(projectId, environmentId, {
    query: {
      enabled: environment.deployedByTool,
      retry: false,
      refetchInterval: (query) => (running(query.state.data?.job) ? 2000 : POLL_MS.environment),
    },
  });
  const commit = environment.deployedByTool ? dev.data?.commit : undefined;
  // The commit the page was read with: the first one read changes nothing.
  const seen = useRef(commit);
  useEffect(() => {
    if (commit === undefined) {
      return;
    }
    if (seen.current !== undefined && seen.current !== commit) {
      void queryClient.invalidateQueries({
        queryKey: getReadEnvironmentPlanQueryKey(projectId, environmentId),
      });
      void queryClient.invalidateQueries({
        queryKey: getListEnvironmentWorkflowsQueryKey(projectId, environmentId),
      });
    }
    seen.current = commit;
  }, [commit, queryClient, projectId, environmentId]);
}
