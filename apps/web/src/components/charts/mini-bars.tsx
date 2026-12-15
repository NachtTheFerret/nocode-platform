import { useTranslation } from "react-i18next";

import { cn } from "#src/lib/utils";

/** The width of a bucket in the drawing, its bar and the gap after it. */
const STEP = 4;
const BAR = 3;
const HEIGHT = 32;

/**
 * The runs of each bucket of a window, drawn small: the finished ones at the bottom, the failed
 * ones over them, for P6 A and P13 A of the big test. Drawn in SVG, not ECharts: a page holds one a
 * row. It takes the width of its box. Each bar tells its bucket and its counts on hover; the whole
 * of it is read as `label`.
 */
export function MiniBars({
  completed,
  failed,
  buckets,
  max: top,
  label,
  className,
}: {
  completed: number[];
  failed: number[];
  /** How each bucket is named on hover: « 14 h ». */
  buckets: string[];
  /** The count at the top, to compare rows on one scale. The highest bar by default. */
  max?: number;
  label: string;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const totals = completed.map((n, index) => n + (failed[index] ?? 0));
  const max = Math.max(1, top ?? 0, ...totals);
  const scale = (n: number) => (n / max) * HEIGHT;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${completed.length * STEP} ${HEIGHT}`}
      preserveAspectRatio="none"
      className={cn("h-8 w-full", className)}
    >
      {completed.map((done, index) => {
        const lost = failed[index] ?? 0;
        const x = index * STEP;
        const bottom = scale(done);
        const over = scale(lost);
        return (
          // oxlint-disable-next-line react/no-array-index-key -- the buckets are fixed and ordered
          <g key={index}>
            <title>
              {t("labelled", {
                label: buckets[index] ?? "",
                text: `${t("runCounts.completed", { count: done })}, ${t("runCounts.failed", { count: lost })}`,
              })}
            </title>
            {/* A bucket with no run keeps a hairline: the hours are counted, not missing. */}
            <rect x={x} y={HEIGHT - 1} width={BAR} height={1} className="fill-border" />
            {done > 0 && (
              <rect
                x={x}
                y={HEIGHT - bottom}
                width={BAR}
                height={bottom}
                className="fill-status-completed"
              />
            )}
            {lost > 0 && (
              <rect
                x={x}
                y={HEIGHT - bottom - over}
                width={BAR}
                height={over}
                className="fill-status-failed"
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
