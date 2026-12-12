import { keepPreviousData } from "@tanstack/react-query";

import { useReadEnvironmentRunStats } from "#src/api/generated/api";
import type { EnvironmentPlace } from "#src/lib/links";
import { statsQuery } from "#src/lib/polling";
import { usePreference } from "#src/lib/preferences";
import { PERIODS, windowStart } from "#src/lib/stats";
import { useNow } from "#src/lib/time";

/**
 * The runs of the last 24 hours of an environment, by the hour and by workflow (revision 8 of the
 * admin API, ADR 0026), and where the window starts. The Monitoring, the dashboard and the
 * Workflows page each draw from this one read: the same window gives the same key, asked once.
 */
export function useRunsOfTheDay(place: EnvironmentPlace, enabled: boolean) {
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const now = useNow();
  const from = windowStart("24h", now, timeZone);
  const day = useReadEnvironmentRunStats(
    place.projectId,
    place.environmentId,
    { from, bucket: PERIODS["24h"].bucket },
    { query: { ...statsQuery, enabled, placeholderData: keepPreviousData } },
  );
  return { day, from };
}
