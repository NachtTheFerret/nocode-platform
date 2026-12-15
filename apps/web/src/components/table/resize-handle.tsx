import { useTranslation } from "react-i18next";

import { formatCount } from "#src/lib/format";
import { clampWidth, MAX_WIDTH, MIN_WIDTH } from "#src/lib/table-layout";
import { cn } from "#src/lib/utils";

/** How far an arrow key sizes a column. */
const STEP = 16;

/**
 * The edge of a column header: dragged, it sizes the column; focused, the arrows do. A target of
 * 12 px across the edge, which draws a line of 2 px as the pointer comes over the header. Inert under
 * a finger, which pans the table instead: the keyboard still sizes the column.
 */
export function ResizeHandle({
  label,
  width,
  onPointerDown,
  onTouchStart,
  onResize,
  active,
}: {
  label: string;
  width: number;
  onPointerDown: (event: unknown) => void;
  onTouchStart: (event: unknown) => void;
  /** The width it asks for, within the bounds of a column. */
  onResize: (width: number) => void;
  active: boolean;
}) {
  const { t } = useTranslation("common");
  const now = Math.round(width);
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={t("table.width", { column: label })}
      aria-valuenow={now}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      aria-valuetext={`${formatCount(now)} pixels`}
      tabIndex={0}
      onPointerDown={(event) => {
        event.stopPropagation();
        onPointerDown(event.nativeEvent);
      }}
      onTouchStart={(event) => onTouchStart(event.nativeEvent)}
      onKeyDown={(event) => {
        const by =
          event.key === "ArrowLeft" ? -STEP : event.key === "ArrowRight" ? STEP : undefined;
        if (by !== undefined) {
          event.preventDefault();
          onResize(clampWidth(width + by));
        }
      }}
      className={cn(
        "absolute inset-y-1 -right-1.5 z-1 w-3 cursor-col-resize touch-none rounded-sm outline-none focus-visible:z-4 pointer-coarse:pointer-events-none",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:rounded-full after:bg-border after:opacity-0 after:transition-opacity after:duration-fast",
        "group-hover/th:after:opacity-100 hover:after:bg-primary/60 focus-visible:bg-primary/15 focus-visible:after:bg-primary focus-visible:after:opacity-100",
        active && "after:bg-primary after:opacity-100",
      )}
    />
  );
}
