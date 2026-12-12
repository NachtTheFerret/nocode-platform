import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { cn } from "#src/lib/utils";

// ECharts, as the conception picked it for the charts of the console (section 7), cut to what
// they draw: bars and lines on a grid, with a tooltip, in SVG, which stays sharp when zoomed and
// is read by the browser tests as elements.
echarts.use([BarChart, LineChart, GridComponent, TooltipComponent, SVGRenderer]);

export type ChartOption = echarts.EChartsCoreOption;

/** The colours and fonts of the page, as ECharts takes them. */
export interface ChartTheme {
  foreground: string;
  muted: string;
  border: string;
  /** The surface of a panel, which parts the segments of a stacked bar. */
  card: string;
  popover: string;
  completed: string;
  failed: string;
  running: string;
  cancelled: string;
  sans: string;
  mono: string;
  /** Whether the viewer asks for less motion: the charts then draw at once. */
  still: boolean;
}

let canvas: CanvasRenderingContext2D | null | undefined;

/**
 * A colour of styles.css as sRGB: the theme writes oklch, which the parser of ECharts does not
 * read (it lightens a colour on hover by parsing it). The browser draws it on a pixel and reads it
 * back. Where nothing can draw, the colour as it is written.
 */
function rgb(color: string) {
  canvas ??= document
    .createElement("canvas")
    .getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | null;
  if (!canvas || color === "") {
    return color;
  }
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = "#000";
  canvas.fillStyle = color;
  canvas.fillRect(0, 0, 1, 1);
  // Its alpha too: the borders of the dark theme are white at 10 %.
  const [r, g, b, a = 255] = canvas.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 100) / 100})`;
}

function readTheme(): ChartTheme {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => rgb(style.getPropertyValue(name).trim());
  return {
    foreground: read("--foreground"),
    muted: read("--muted-foreground"),
    border: read("--border"),
    card: read("--card"),
    popover: read("--popover"),
    completed: read("--status-completed"),
    failed: read("--status-failed"),
    running: read("--status-running"),
    cancelled: read("--status-cancelled"),
    sans: style.getPropertyValue("--font-sans").trim() || "sans-serif",
    mono: style.getPropertyValue("--font-mono").trim() || "monospace",
    still: matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
}

/** Read again when the theme changes: the class `dark` of the root, or the motion asked for. */
let theme: { key: string; value: ChartTheme } | undefined;

function themeKey() {
  return `${document.documentElement.className}|${matchMedia("(prefers-reduced-motion: reduce)").matches}`;
}

function subscribeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  motion.addEventListener("change", listener);
  return () => {
    observer.disconnect();
    motion.removeEventListener("change", listener);
  };
}

function themeSnapshot() {
  const key = themeKey();
  if (theme?.key !== key) {
    theme = { key, value: readTheme() };
  }
  return theme.value;
}

/** The theme of the charts, which changes with the theme of the page. */
export function useChartTheme() {
  return useSyncExternalStore(subscribeTheme, themeSnapshot);
}

/** What every chart shares: its font, its tooltip, its axes, its motion. */
export function baseOption(theme: ChartTheme): ChartOption {
  return {
    animation: !theme.still,
    animationDurationUpdate: 200,
    textStyle: { fontFamily: theme.sans, color: theme.muted },
    tooltip: {
      backgroundColor: theme.popover,
      borderColor: theme.border,
      borderWidth: 1,
      padding: [6, 8],
      textStyle: { color: theme.foreground, fontFamily: theme.sans, fontSize: 12 },
      extraCssText: "border-radius: 6px; box-shadow: 0 4px 12px rgb(0 0 0 / 0.25);",
      // Within the chart: a tooltip that goes out of the panel is cut by its rounded corners.
      confine: true,
    },
  };
}

/**
 * A chart of ECharts in a box that the page sizes: drawn again when the box or the option
 * changes. It is an image for assistive technologies, named by `label`: the summary of what it
 * shows, as a sentence. What it shows is also given in words or in a table beside it.
 */
export function Chart({
  option,
  label,
  className,
}: {
  option: ChartOption;
  label: string;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts>(null);

  useLayoutEffect(() => {
    const element = box.current!;
    const instance = echarts.init(element, null, { renderer: "svg" });
    chart.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(element);
    return () => {
      observer.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    // Not merged: a series that went away (a workflow filtered out) goes away from the chart.
    chart.current?.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div role="img" aria-label={label} className={cn("h-48 w-full min-w-0", className)}>
      {/* The SVG of ECharts is an image of its own to assistive technologies: the box names it. */}
      <div ref={box} aria-hidden className="size-full" />
    </div>
  );
}
