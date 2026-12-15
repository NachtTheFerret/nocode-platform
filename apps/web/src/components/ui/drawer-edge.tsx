import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { formatCount } from "#src/lib/format";
import { setDrawerWidth, usePreference } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

/** How far an arrow key moves the edge of a drawer. */
const STEP = 16;
/** The narrowest a drawer gets, and the widest. */
export const DRAWER_MIN = 280;
const DRAWER_MAX = 1200;
/** What a drawer at its widest leaves beside it, of what holds it. */
const ROOM = 320;

/** What holds a drawer: a box of `display: contents` has no width, what holds it does. */
function holderOf(drawer: HTMLElement) {
  let holder = drawer.parentElement;
  while (holder && getComputedStyle(holder).display === "contents") holder = holder.parentElement;
  return holder;
}

/** The widest a drawer gets in what holds it. */
function widest(drawer: HTMLElement, min: number) {
  const holder = holderOf(drawer)?.getBoundingClientRect().width ?? window.innerWidth;
  return Math.max(min, Math.min(DRAWER_MAX, Math.round(holder - ROOM)));
}

/**
 * The width the viewer gave a drawer, kept in this browser under its `id`: `undefined` while it
 * has its own. While its edge is dragged, the width under the pointer, kept once it is let go.
 */
export function useDrawerWidth(id: string) {
  const saved = usePreference((preferences) => preferences.drawers[id]);
  const [dragged, setDragged] = useState<number>();
  return {
    width: dragged ?? saved,
    drag: setDragged,
    save: (width: number | undefined) => {
      setDragged(undefined);
      setDrawerWidth(id, width === undefined ? undefined : Math.round(width));
    },
  };
}

/**
 * The inner edge of a drawer, inside it: the left edge of a drawer on the right, or the right edge
 * of a panel on the left (the explorer of the editor). Dragged, it sizes the drawer, which keeps
 * that width from one visit to the next; focused, the arrows do; a double click gives the drawer
 * its own width back. A target of 12 px across the edge, which draws a line of 2 px under the
 * pointer. Inert under a finger, as the edges of the columns are: the keyboard still sizes it.
 */
export function DrawerEdge({
  label,
  size,
  side = "left",
  min = DRAWER_MIN,
}: {
  /** What it sizes: « Largeur du panneau du run ». */
  label: string;
  size: ReturnType<typeof useDrawerWidth>;
  /** The side of the drawer the edge is on: left for a drawer on the right. */
  side?: "left" | "right";
  /** The narrowest the drawer gets. */
  min?: number;
}) {
  const { t } = useTranslation(["shell", "common"]);
  const edge = useRef<HTMLSpanElement>(null);
  /** The width of the drawer as drawn, and the widest it may be where it is. */
  const [drawn, setDrawn] = useState({ now: 0, max: DRAWER_MAX });
  const start = useRef<{ x: number; width: number; moved: boolean }>(undefined);
  const [active, setActive] = useState(false);

  useLayoutEffect(() => {
    const drawer = edge.current?.parentElement;
    if (!drawer) return;
    const measure = () =>
      setDrawn({ now: Math.round(drawer.getBoundingClientRect().width), max: widest(drawer, min) });
    measure();
    // Its own width, and that of what holds it, which bounds it.
    const observer = new ResizeObserver(measure);
    observer.observe(drawer);
    const holder = holderOf(drawer);
    if (holder) observer.observe(holder);
    return () => observer.disconnect();
  }, [min]);

  const clamp = (width: number) => Math.min(Math.max(width, min), drawn.max);
  // Away from the drawer widens it: to the left of a left edge, to the right of a right one.
  const outward = side === "left" ? -1 : 1;
  const at = (clientX: number) => start.current!.width + outward * (clientX - start.current!.x);

  return (
    <span
      ref={edge}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={drawn.now}
      aria-valuemin={min}
      aria-valuemax={drawn.max}
      aria-valuetext={`${formatCount(drawn.now)} pixels`}
      title={t("common:drawer.resize")}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // No text selected on the way.
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, width: drawn.now, moved: false };
        setActive(true);
      }}
      onPointerMove={(event) => {
        if (!start.current) return;
        start.current.moved = true;
        size.drag(clamp(at(event.clientX)));
      }}
      onPointerUp={(event) => {
        if (!start.current) return;
        // A click alone keeps the width it had: its own stays its own.
        if (start.current.moved) size.save(clamp(at(event.clientX)));
        start.current = undefined;
        setActive(false);
      }}
      onPointerCancel={() => {
        start.current = undefined;
        setActive(false);
        size.drag(undefined);
      }}
      onDoubleClick={() => size.save(undefined)}
      onKeyDown={(event) => {
        const by =
          event.key === "ArrowLeft"
            ? -outward * STEP
            : event.key === "ArrowRight"
              ? outward * STEP
              : undefined;
        if (by === undefined) return;
        event.preventDefault();
        size.save(clamp((size.width ?? drawn.now) + by));
      }}
      className={cn(
        "absolute inset-y-0 z-30 w-3 cursor-col-resize touch-none outline-none pointer-coarse:pointer-events-none",
        side === "left" ? "left-0 -translate-x-1/2" : "right-0 translate-x-1/2",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-primary/60 after:opacity-0 after:transition-opacity after:duration-fast",
        "hover:after:opacity-100 focus-visible:bg-primary/15 focus-visible:after:bg-primary focus-visible:after:opacity-100",
        active && "after:bg-primary after:opacity-100",
      )}
    />
  );
}
