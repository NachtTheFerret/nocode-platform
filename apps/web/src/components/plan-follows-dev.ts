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
 * commit, and again when its deploy ends. They are kept a minute, so a workflow committed and
 * deployed stayed missing from the page until it was reloaded (test of 2026-12-13). Dev writes the
 * commit it runs as it starts its applications, before they answer: read then alone, they were
 * still the old ones, or none (J18). Dev is read as « Code déployé » reads it: every 2 s while it
 * deploys, at the pace of the environment otherwise. Another environment is deployed outside the
 * tool, which cannot tell when: its descriptions keep their minute.
 *
 * Gives the names of the applications Dev starts while it deploys: they may not answer yet.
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
  const state = environment.deployedByTool ? dev.data : undefined;
  // The commit Dev runs, and when its last deploy ended: either changing reads the page again.
  const deploy = state && `${state.commit ?? ""} ${state.job?.endedAt ?? ""}`;
  // The deploy the page was read with: the first one read changes nothing.
  const seen = useRef(deploy);
  useEffect(() => {
    if (deploy === undefined) {
      return;
    }
    if (seen.current !== undefined && seen.current !== deploy) {
      void queryClient.invalidateQueries({
        queryKey: getReadEnvironmentPlanQueryKey(projectId, environmentId),
      });
      void queryClient.invalidateQueries({
        queryKey: getListEnvironmentWorkflowsQueryKey(projectId, environmentId),
      });
    }
    seen.current = deploy;
  }, [deploy, queryClient, projectId, environmentId]);
  return state && running(state.job)
    ? { starting: state.applications.map((application) => application.name) }
    : { starting: undefined };
}

const names = new Intl.ListFormat("fr", { type: "conjunction" });

/**
 * What a page of Dev says while its applications start, rather than that it has nothing or that
 * nothing answers.
 */
export function startingWords(starting: string[]) {
  if (starting.length === 0) {
    return "Dev se déploie : ses workflows se liront dès que ses applications répondront.";
  }
  return starting.length === 1
    ? `${starting[0]} démarre : ses workflows se liront dès qu'elle répondra.`
    : `${names.format(starting)} démarrent : leurs workflows se liront dès qu'elles répondront.`;
}
