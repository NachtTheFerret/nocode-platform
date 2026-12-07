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
import {
  BAR_KEYS,
  DURATIONS,
  FILTERED_STATUSES,
  ORDER_WORDS,
  parseQuery,
  PERIODS,
  queryParts,
  type RunQuery,
  STATUS_WORDS,
} from "#src/lib/run-query";

/** What each key of the bar filters on, and its icon: the list says it beside the key. */
const KEY_HINTS: Record<string, { icon: LucideIcon; hint: string }> = {
  statut: { icon: CircleDot, hint: "Statut du run" },
  workflow: { icon: Workflow, hint: "Workflow lancé" },
  version: { icon: Tag, hint: "Version du workflow" },
  depuis: { icon: Clock, hint: "Démarré depuis" },
  avant: { icon: CalendarClock, hint: "Démarré avant" },
  durée: { icon: Timer, hint: "Durée du run" },
  étape: { icon: ListOrdered, hint: "Étape du run" },
  erreur: { icon: TriangleAlert, hint: "Texte de l'erreur" },
  tri: { icon: ArrowDownUp, hint: "Ordre de la liste" },
};

const KEYS: BarKey[] = BAR_KEYS.map((word) => ({ word, ...KEY_HINTS[word]! }));

/** What the bar proposes after a key: its values, or examples of them. */
function valuesOf(key: string, workflows: string[]): BarValue[] {
  switch (key) {
    case "statut":
      return FILTERED_STATUSES.map((status) => ({
        word: STATUS_WORDS[status],
        icon: <RunStatusIcon status={status} className="size-3.5" />,
      }));
    case "workflow":
      return workflows.map((word) => ({ word }));
    case "tri":
      return Object.values(ORDER_WORDS).map((word) => ({ word }));
    case "depuis":
      return PERIODS.map((period) => ({ word: period.value, hint: period.label }));
    case "durée":
      return DURATIONS.map((duration) => ({ word: duration.value, hint: duration.label }));
    default:
      return [];
  }
}

/** The words of the query of the runs, the bar completing `workflow:` with `workflows`. */
export function runBar(workflows: string[]): BarLanguage<RunQuery> {
  return {
    keys: KEYS,
    values: (key) => valuesOf(key, workflows),
    parse: parseQuery,
    parts: queryParts,
  };
}
