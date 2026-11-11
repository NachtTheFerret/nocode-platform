import { useMemo, useState } from "react";

import type { AdminRuns } from "#src/api/generated/api.schemas";

/**
 * The rows a list shows, live, without new runs pushing them away: the runs of its first read stay,
 * and those that came since above them wait (`newcomers`) until the viewer shows them all. A run
 * under the last row held came up from the next page as others left the filters: older than every
 * row shown, it is no news, and shows in its place, where the cursor of the next page (the last
 * run read) never skips it. When none of the rows shown is left on the page (they finished, or
 * were pushed out), it shows what it has. `key` names the list: another list starts again. While
 * the list of other filters loads (placeholder data), it keeps showing the previous rows, the runs
 * it held still held.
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
  const ids = shown?.key === key || runs.isPlaceholderData ? shown?.ids : undefined;
  const last = data && ids ? data.runs.findLastIndex((run) => ids.has(run.id)) : -1;
  const newcomers =
    data && ids ? data.runs.filter((run, index) => index < last && !ids.has(run.id)) : [];
  const rows = useMemo(() => {
    if (!runs.data) {
      return [];
    }
    if (!ids) {
      return runs.data.runs;
    }
    const held = runs.data.runs.findLastIndex((run) => ids.has(run.id));
    return runs.data.runs.filter((run, index) => index > held || ids.has(run.id));
  }, [runs.data, ids]);
  const showAll = () => {
    if (data) {
      setShown({ key, ids: new Set(data.runs.map((run) => run.id)) });
    }
  };
  return { rows, newcomers, showAll };
}
