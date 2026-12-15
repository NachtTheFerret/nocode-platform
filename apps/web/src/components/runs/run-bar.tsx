import {
  ArrowDownUp,
  CalendarClock,
  CircleDot,
  Clock,
  type LucideIcon,
  ListOrdered,
  Tag,
  Timer,
  TriangleAlert,
  Workflow,
} from "lucide-react";

import type { BarKey, BarLanguage, BarValue } from "#src/components/query-bar";
import { RunStatusIcon } from "#src/components/status";
import { i18n } from "#src/i18n/i18n";
import { barWords, plain } from "#src/lib/query-words";
import {
  durations,
  FILTERED_STATUSES,
  parseQuery,
  periods,
  queryParts,
  runKeyOf,
  type RunQuery,
  spanWord,
} from "#src/lib/run-query";

type Key = Exclude<keyof RunQuery, "q">;

/** The keys of the bar in their order, each with its icon. */
const KEY_ICONS: Record<Key, LucideIcon> = {
  status: CircleDot,
  workflow: Workflow,
  version: Tag,
  since: Clock,
  before: CalendarClock,
  duration: Timer,
  step: ListOrdered,
  error: TriangleAlert,
  sort: ArrowDownUp,
};

/** Each key by its word in the language shown, and what it filters on, said beside it. */
const barKeys = (): BarKey[] =>
  (Object.entries(KEY_ICONS) as [Key, LucideIcon][]).map(([key, icon]) => ({
    word: barWords("runKeys")[key],
    icon,
    hint: i18n.t(`runs:keyHints.${key}`),
  }));

/** What the bar proposes after a key: its values, or examples of them. */
function valuesOf(key: string, workflows: string[]): BarValue[] {
  switch (runKeyOf().get(plain(key))) {
    case "status":
      return FILTERED_STATUSES.map((status) => ({
        word: barWords("runStatuses")[status],
        icon: <RunStatusIcon status={status} className="size-3.5" />,
      }));
    case "workflow":
      return workflows.map((word) => ({ word }));
    case "sort":
      return Object.values(barWords("runOrders")).map((word) => ({ word }));
    case "since":
      return periods().map((period) => ({ word: spanWord(period.value), hint: period.label }));
    case "duration":
      return durations().map((duration) => ({ word: duration.value, hint: duration.label }));
    default:
      return [];
  }
}

/** The words of the query of the runs, the bar completing `workflow:` with `workflows`. */
export function runBar(workflows: string[]): BarLanguage<RunQuery> {
  return {
    keys: barKeys(),
    values: (key) => valuesOf(key, workflows),
    parse: parseQuery,
    parts: queryParts,
  };
}
