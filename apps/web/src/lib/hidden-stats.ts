import type { AdminRunStats } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";

import {
  getListHiddenStatsQueryKey,
  useHideStats,
  useListHiddenStats,
  useShowStats,
} from "#src/api/generated/api";

/**
 * The workflows a project leaves out of its statistics (ADR 0022, « Masquer des statistiques »):
 * `undefined` while they are read. A read that fails hides none: the statistics then count every
 * workflow, as before the filter.
 */
export function useHiddenStats(projectId: string): ReadonlySet<string> | undefined {
  const hidden = useListHiddenStats(projectId, {
    query: { enabled: projectId !== "", retry: false, staleTime: 60_000 },
  });
  if (hidden.data) return new Set(hidden.data.workflows);
  return hidden.isError ? new Set() : undefined;
}

/** Hides a workflow from the statistics, or shows it again; the list as the tool answers it. */
export function useToggleHiddenStats(projectId: string) {
  const queryClient = useQueryClient();
  const settle = {
    onSuccess: (data: { workflows: string[] }) => {
      queryClient.setQueryData(getListHiddenStatsQueryKey(projectId), data);
    },
  };
  const hide = useHideStats({ mutation: settle });
  const show = useShowStats({ mutation: settle });
  return {
    pending: hide.isPending || show.isPending,
    failed: hide.isError || show.isError,
    set: (workflow: string, hidden: boolean) => {
      hide.reset();
      show.reset();
      (hidden ? hide : show).mutate({ projectId, workflow });
    },
  };
}

/** None hidden: while they are read, the figures of the day wait for nothing. */
export const NONE_HIDDEN: ReadonlySet<string> = new Set();

/** The runs of the statistics without those of the workflows hidden. */
export function statsWithout(stats: AdminRunStats, hidden: ReadonlySet<string>): AdminRunStats {
  if (hidden.size === 0) return stats;
  return { ...stats, workflows: stats.workflows.filter((each) => !hidden.has(each.slug)) };
}

/** The workflows hidden among those an environment knows, in their order. */
export const hiddenAmong = (slugs: readonly string[], hidden: ReadonlySet<string>) =>
  slugs.filter((slug) => hidden.has(slug));
