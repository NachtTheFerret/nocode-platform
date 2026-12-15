import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { AdminRunStats } from "#src/api/generated/api.schemas";
import type { ChartOption, ChartTheme } from "#src/components/charts/chart";
import { usePreference } from "#src/lib/preferences";
import { bucketLabel } from "#src/lib/stats";

/** The labels of the buckets of an answer of the statistics, as its axis writes them. */
export function useBucketLabels(
  data: { buckets: (string | null)[]; bucket: AdminRunStats["bucket"] | "1m" } | undefined,
) {
  const timeZone = usePreference((preferences) => preferences.timeZone);
  // Written again when the language changes.
  const { language } = useTranslation().i18n;
  return useMemo(
    () =>
      data?.buckets.map((start) =>
        start === null ? "" : bucketLabel(start, data.bucket, timeZone),
      ) ?? [],
    // oxlint-disable-next-line react/exhaustive-deps -- `bucketLabel` writes in the language shown
    [data, timeZone, language],
  );
}

/** The axes of a chart over the buckets: the hours in mono, a grid that stays behind. */
export function bucketAxes(
  theme: ChartTheme,
  labels: string[],
  value: (n: number) => string,
): ChartOption {
  return {
    grid: { left: 4, right: 12, top: 12, bottom: 4, containLabel: true },
    xAxis: {
      type: "category",
      data: labels,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: theme.border } },
      axisLabel: { color: theme.muted, fontFamily: theme.mono, fontSize: 11, hideOverlap: true },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      splitNumber: 3,
      axisLabel: { color: theme.muted, fontSize: 11, formatter: value },
      splitLine: { lineStyle: { color: theme.border, type: "dashed" } },
    },
  };
}
