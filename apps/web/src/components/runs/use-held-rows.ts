import { useMemo, useState } from "react";

import type { AdminRuns } from "#src/api/generated/api.schemas";

/**
 * The rows a list shows, live, without new runs pushing them away: the runs of its first read stay,
 * and those that came since wait (`newcomers`) until the viewer shows them all. When none of the
 * rows shown is left on the page (they finished, or were pushed out), it shows what it has. `key`
 * names the list: another list starts again. While the list of other filters loads (placeholder
 * data), it keeps showing the previous rows, and holds nothing.
 */
export function useHeldRows(
  runs: { data: AdminRuns | undefined; isPlaceholderData: boolean },
  key: string,
) {
  const [shown, setShown] = useState<{ key: string; ids: Set<string> } | null>(null);
  const data = runs.isPlaceholderData ? undefined : runs.data;
  // During the render, as React keeps what an earlier render saw: in an effect, the list would be
  // drawn twice, its newcomers flashing in it.
  if (
    data &&
    (shown?.key !== key ||
      (data.runs.length > 0 && !data.runs.some((run) => shown.ids.has(run.id))))
  ) {
    setShown({ key, ids: new Set(data.runs.map((run) => run.id)) });
  }
  const ids = shown?.key === key ? shown.ids : undefined;
  const newcomers = data && ids ? data.runs.filter((run) => !ids.has(run.id)) : [];
  const rows = useMemo(
    () =>
      runs.data ? (ids ? runs.data.runs.filter((run) => ids.has(run.id)) : runs.data.runs) : [],
    [runs.data, ids],
  );
  const showAll = () => {
    if (data) {
      setShown({ key, ids: new Set(data.runs.map((run) => run.id)) });
    }
  };
  return { rows, newcomers, showAll };
}
