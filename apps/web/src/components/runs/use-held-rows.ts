import { useMemo, useState } from "react";

import type { AdminRuns } from "#src/api/generated/api.schemas";

type Runs = AdminRuns["runs"];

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
  /** The runs of a read, held from now on. */
  const hold = (read: AdminRuns) => setShown({ key, ids: new Set(read.runs.map((run) => run.id)) });
  // During the render, as React keeps what an earlier render saw: in an effect, the list would be
  // drawn twice, its newcomers flashing in it.
  if (
    data &&
    (shown?.key !== key ||
      (data.runs.length > 0 && !data.runs.some((run) => shown.ids.has(run.id))))
  ) {
    hold(data);
  }
  const ids = shown?.key === key || runs.isPlaceholderData ? shown?.ids : undefined;
  const { rows, newcomers } = useMemo((): { rows: Runs; newcomers: Runs } => {
    if (!runs.data) {
      return { rows: [], newcomers: [] };
    }
    if (!ids) {
      return { rows: runs.data.runs, newcomers: [] };
    }
    // The last row held, found once for both.
    const last = runs.data.runs.findLastIndex((run) => ids.has(run.id));
    return {
      rows: runs.data.runs.filter((run, index) => index > last || ids.has(run.id)),
      // None while the rows of other filters are shown: they are not news of these.
      newcomers: runs.isPlaceholderData
        ? []
        : runs.data.runs.filter((run, index) => index < last && !ids.has(run.id)),
    };
  }, [runs.data, runs.isPlaceholderData, ids]);
  const showAll = () => {
    if (data) {
      hold(data);
    }
  };
  return { rows, newcomers, showAll };
}
