import { cn } from "#src/lib/utils";

const WIDTH = 96;
const HEIGHT = 20;
/** Room for the stroke at the top and the bottom: a peak is not cut. */
const PAD = 1.5;

/**
 * A count over the buckets of a window, drawn small in the row that gives its total (P5 A of the
 * big test): a line from the first bucket to the last, over a baseline, on the scale of its table
 * (`max`): one failure does not rise as high as five in the row below.
 * Drawn in SVG, not ECharts: a table of ten rows would hold ten chart instances. Its sentence,
 * `label`, says its peak to a screen reader and on hover.
 */
export function Sparkline({
  values,
  max: top,
  label,
  tone = "failed",
  className,
}: {
  values: number[];
  /** The value at the top: the highest of the rows it is compared with. Its own by default. */
  max?: number;
  label: string;
  /** Failures in their colour; a count that is no failure (requests) in the colour of text. */
  tone?: "failed" | "neutral";
  className?: string;
}) {
  const max = Math.max(1, top ?? 0, ...values);
  const step = values.length > 1 ? (WIDTH - 2 * PAD) / (values.length - 1) : 0;
  const points = values
    .map((value, index) => {
      const x = PAD + index * step;
      const y = HEIGHT - PAD - (value / max) * (HEIGHT - 2 * PAD);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className={cn("h-5 w-24 shrink-0", className)}
    >
      <title>{label}</title>
      <line
        x1={PAD}
        x2={WIDTH - PAD}
        y1={HEIGHT - PAD}
        y2={HEIGHT - PAD}
        className="stroke-border"
        strokeWidth={1}
      />
      <polyline
        points={points}
        fill="none"
        className={tone === "failed" ? "stroke-status-failed" : "stroke-foreground"}
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
