import { Ban, Database, Hourglass, Maximize, Minus, Plus } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { EnvironmentHealth } from "#src/api/generated/api.schemas";
import { lookOf, StateDisc } from "#src/components/sidebar-place";
import { Button } from "#src/components/ui/button";
import { PLACE_ICON } from "#src/lib/appearance";
import { countOf } from "#src/lib/format";
import { cn } from "#src/lib/utils";

import { eventKey, type FluxGraph, type Related } from "./graph";
import type { FluxLayout } from "./layout";

const MIN = 0.3;
const MAX = 2;
/** Under this, the boxes say their slugs and states only: their triggers would not read. */
const COMPACT = 0.85;

interface View {
  x: number;
  y: number;
  scale: number;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * The Flux drawn: the boxes of the applications (a row per workflow), the database, the ovals of
 * the events and the legs between them, on a canvas the viewer moves (drag the background) and
 * zooms (Ctrl and the wheel, or the buttons). The first view fits it, at 100 % at most and 50 %
 * at least. A choice lights its paths and dims the rest.
 */
export function FluxCanvas({
  graph,
  layout,
  health,
  failed,
  selection,
  related,
  onSelect,
  onOpen,
  children,
}: {
  graph: FluxGraph;
  layout: FluxLayout;
  health: EnvironmentHealth | undefined;
  failed: boolean;
  selection: string | undefined;
  related: Related | undefined;
  onSelect: (key: string | undefined) => void;
  /** Enter on what is already chosen: its page, where it has one. */
  onOpen: (key: string) => void;
  /** The panel of the choice, over the canvas. */
  children?: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const fitted = useRef(false);

  const fit = useCallback(() => {
    const box = host.current?.getBoundingClientRect();
    if (!box || box.width === 0) {
      return;
    }
    // A touch screen keeps its targets of 44 px: its first view is never under 100 %.
    const coarse = matchMedia("(pointer: coarse)").matches;
    const scale = coarse
      ? 1
      : clamp(Math.min(box.width / layout.width, box.height / layout.height, 1), 0.5, 1);
    setView({
      scale,
      x: Math.max(0, (box.width - layout.width * scale) / 2),
      y: Math.max(0, (box.height - layout.height * scale) / 2),
    });
  }, [layout.width, layout.height]);

  useLayoutEffect(() => {
    if (!fitted.current) {
      fitted.current = true;
      fit();
    }
  }, [fit]);

  // Ctrl and the wheel zoom around the pointer; the page does not scroll then.
  useEffect(() => {
    const element = host.current;
    if (!element) {
      return;
    }
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) {
        return;
      }
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const [px, py] = [event.clientX - box.left, event.clientY - box.top];
      setView((current) => {
        const scale = clamp(current.scale * Math.exp(-event.deltaY / 400), MIN, MAX);
        const ratio = scale / current.scale;
        return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio };
      });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const down = (event: PointerEvent<HTMLDivElement>) => {
    // The background only: a box, a row or an oval is chosen, not dragged.
    if ((event.target as HTMLElement).closest("[data-flux-item]")) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) {
      return;
    }
    const [dx, dy] = [event.clientX - current.x, event.clientY - current.y];
    if (!current.moved && Math.hypot(dx, dy) < 4) {
      return;
    }
    current.moved = true;
    current.x = event.clientX;
    current.y = event.clientY;
    setView((value) => ({ ...value, x: value.x + dx, y: value.y + dy }));
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    drag.current = null;
    // A click on the background, not a drag: nothing chosen any more.
    if (current && !current.moved && event.target === event.currentTarget) {
      onSelect(undefined);
    }
  };
  const zoomBy = (factor: number) =>
    setView((current) => {
      const box = host.current!.getBoundingClientRect();
      const [px, py] = [box.width / 2, box.height / 2];
      const scale = clamp(current.scale * factor, MIN, MAX);
      const ratio = scale / current.scale;
      return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio };
    });

  // Arrows go from one thing to the next in reading order; one of them takes Tab.
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(host.current?.querySelectorAll<HTMLElement>("[data-flux-item]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) {
      return;
    }
    const step =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? -1
          : 0;
    if (step !== 0) {
      event.preventDefault();
      items[clamp(at + step, 0, items.length - 1)]?.focus();
    }
    if (event.key === "Escape" && selection) {
      onSelect(undefined);
    }
  };
  const [roving, setRoving] = useState<string | undefined>(undefined);
  const first = graph.boxes[0]?.key;
  const tabStop = roving ?? selection ?? first;

  const compact = view.scale < COMPACT;
  const lit = (key: string | undefined, kind: "rows" | "boxes" | "events") =>
    !related || (key !== undefined && related[kind].has(key));
  const item = (key: string) => ({
    "data-flux-item": key,
    "aria-pressed": selection === key,
    tabIndex: tabStop === key ? 0 : -1,
    onFocus: () => setRoving(key),
    onClick: () => (selection === key ? onOpen(key) : onSelect(key)),
  });
  const healthOf = (applicationId: string) =>
    health?.applications.find((candidate) => candidate.applicationId === applicationId);

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={host}
        role="group"
        aria-label="Le flux : applications, workflows et événements"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onKeyDown={keys}
        className="relative h-[min(70dvh,46rem)] min-h-96 touch-none overflow-hidden rounded-xl border bg-muted/20 select-none"
      >
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        >
          <svg
            aria-hidden
            width={layout.width}
            height={layout.height}
            className="pointer-events-none absolute inset-0 overflow-visible"
          >
            <defs>
              <marker
                id="flux-head"
                viewBox="0 0 6 6"
                refX="6"
                refY="3"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M0 0 L6 3 L0 6 z" className="fill-muted-foreground" />
              </marker>
              <marker
                id="flux-head-lit"
                viewBox="0 0 6 6"
                refX="6"
                refY="3"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M0 0 L6 3 L0 6 z" className="fill-primary" />
              </marker>
            </defs>
            {layout.legs.map((leg) => {
              const on = related
                ? related.events.has(leg.event) && related.rows.has(leg.row)
                : false;
              const dim = related !== undefined && !on;
              return (
                <polyline
                  key={leg.key}
                  points={leg.points.map(([x, y]) => `${x},${y}`).join(" ")}
                  fill="none"
                  strokeWidth={on ? 2 : 1.5}
                  strokeDasharray={leg.dashed ? "5 4" : undefined}
                  markerEnd={on ? "url(#flux-head-lit)" : "url(#flux-head)"}
                  className={cn(
                    on ? "stroke-primary" : "stroke-muted-foreground",
                    dim && "opacity-40",
                  )}
                />
              );
            })}
            {layout.legs
              .filter((leg) => leg.toward === "oval")
              .map((leg) => (
                <circle
                  key={`${leg.key}:dot`}
                  cx={leg.points[0]![0]}
                  cy={leg.points[0]![1]}
                  r={3}
                  className={cn(
                    "fill-muted-foreground",
                    related && !related.rows.has(leg.row) && "opacity-40",
                  )}
                />
              ))}
          </svg>

          {graph.boxes.map((box) => {
            const rect = layout.boxes.get(box.key);
            if (!rect) {
              return null;
            }
            const mine = box.application ? healthOf(box.application.id) : undefined;
            const look = box.application ? lookOf(true, mine, failed) : undefined;
            const Icon =
              box.kind === "database"
                ? Database
                : box.application?.type === "web"
                  ? PLACE_ICON.globe.icon
                  : PLACE_ICON.server.icon;
            const name = box.kind === "database" ? "Base de données" : box.application!.name;
            const label =
              box.kind === "database"
                ? `utilisée par ${graph.boxes
                    .filter((other) => other.kind === "api")
                    .map((other) => other.application!.name)
                    .join(" et ")}`
                : `${box.kind === "web" ? "application web" : "API"}, ${look?.short.toLowerCase()}${box.kind === "api" ? `, ${countOf(box.rows.length, "workflow")}` : ""}`;
            return (
              <div
                key={box.key}
                className={cn(
                  "absolute flex flex-col rounded-lg border bg-card shadow-sm",
                  !lit(box.key, "boxes") && "border-border/40",
                  selection === box.key && "ring-2 ring-primary",
                )}
                style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
              >
                <button
                  type="button"
                  {...item(box.key)}
                  className="flex h-10 shrink-0 items-center gap-2 rounded-t-lg border-b px-3 text-left text-sm font-medium outline-none hover:bg-row-hover focus-visible:inset-ring-2 focus-visible:inset-ring-ring pointer-coarse:h-11"
                >
                  <span aria-hidden className="relative flex shrink-0">
                    <Icon className={cn("size-4", look?.tone ?? "text-muted-foreground")} />
                    {look && <StateDisc disc={look.disc} />}
                  </span>
                  <span title={name} className="min-w-0 truncate">
                    {name}
                  </span>
                  {box.application && (
                    <span className="ml-auto font-mono text-xs text-muted-foreground">
                      {box.application.slug}
                    </span>
                  )}
                  {/* After what it shows, in its name: as a voice control reads it. */}
                  <span className="sr-only">: {label}</span>
                </button>
                {box.kind === "api" && !box.described && (
                  <p className="px-3 py-2 text-xs text-muted-foreground">
                    Ses workflows ne se lisent pas : elle ne les décrit pas, ou ne répond pas.
                  </p>
                )}
                {box.kind === "web" && (
                  <p className="truncate px-3 py-2 font-mono text-xs text-muted-foreground">
                    {box.url}
                  </p>
                )}
                {box.kind === "database" && (
                  <div className="flex flex-col px-3 py-2 text-xs text-muted-foreground">
                    <span>
                      Utilisée par{" "}
                      {graph.boxes
                        .filter((other) => other.kind === "api")
                        .map((other) => other.application!.name)
                        .join(", ")}
                    </span>
                    <span>Événements gardés ici jusqu'à ce que leurs écouteurs les reçoivent</span>
                  </div>
                )}
                {box.rows.map((row) => {
                  const words = [
                    row.disabled ? "désactivé" : undefined,
                    `lancé par ${row.trigger.charAt(0).toLowerCase()}${row.trigger.slice(1)}`,
                    row.emits.length > 0 ? `émet ${row.emits.join(", ")}` : undefined,
                    row.late ? "en retard" : undefined,
                    row.failed > 0 ? `${countOf(row.failed, "échec")} en 24 h` : undefined,
                  ]
                    .filter(Boolean)
                    .join(", ");
                  return (
                    <button
                      key={row.key}
                      type="button"
                      {...item(row.key)}
                      className={cn(
                        "flex h-10 shrink-0 flex-col justify-center px-3 text-left outline-none hover:bg-row-hover focus-visible:inset-ring-2 focus-visible:inset-ring-ring pointer-coarse:h-11",
                        selection === row.key && "bg-primary/10",
                      )}
                    >
                      <span className="flex items-center gap-1.5 text-[0.8rem]">
                        <span
                          className={cn(
                            "truncate font-mono",
                            row.disabled && "text-muted-foreground",
                          )}
                          title={row.slug}
                        >
                          {row.slug}
                        </span>
                        {row.late && (
                          <Hourglass aria-hidden className="size-3 text-status-waiting" />
                        )}
                        {row.disabled && (
                          <Ban aria-hidden className="size-3 text-muted-foreground" />
                        )}
                        {row.failed > 0 && (
                          <span className="ml-auto font-mono text-xs text-status-failed">
                            {row.failed}
                          </span>
                        )}
                      </span>
                      {!compact && (
                        // On the tint of a choice, the text keeps its contrast: the colour of the text.
                        <span
                          title={row.trigger}
                          className={cn(
                            "truncate text-xs",
                            selection === row.key ? "text-foreground" : "text-muted-foreground",
                          )}
                        >
                          {row.trigger}
                        </span>
                      )}
                      <span className="sr-only">: {words}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}

          {graph.events.map((event) => {
            const rect = layout.ovals.get(event.name);
            if (!rect) {
              return null;
            }
            const key = eventKey(event.name);
            const of = (rows: typeof event.emitters) =>
              rows.map((row) => `${row.slug} (${row.application.name})`).join(", ");
            const label = [
              "événement",
              event.emitters.length > 0 ? `émis par ${of(event.emitters)}` : undefined,
              event.listeners.length > 0 ? `écouté par ${of(event.listeners)}` : undefined,
              event.waiters.length > 0 ? `attendu par ${of(event.waiters)}` : undefined,
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <button
                key={key}
                type="button"
                {...item(key)}
                className={cn(
                  "hit-area absolute flex items-center justify-center rounded-full border bg-background px-2 font-mono text-[0.7rem] outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring",
                  !lit(event.name, "events") && "border-border/40 opacity-60",
                  selection === key && "border-primary bg-primary/10",
                )}
                style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
              >
                <span className="truncate">{event.name}</span>
                <span className="sr-only">: {label}</span>
              </button>
            );
          })}
        </div>

        {children}

        <div className="absolute bottom-3 left-3 flex items-center gap-1 rounded-lg border bg-popover p-1 shadow-sm">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Dézoomer"
            onClick={() => zoomBy(1 / 1.2)}
          >
            <Minus aria-hidden />
          </Button>
          <span className="w-12 text-center font-mono text-xs tabular-nums" aria-live="polite">
            {Math.round(view.scale * 100)} %
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Zoomer"
            onClick={() => zoomBy(1.2)}
          >
            <Plus aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={fit}>
            <Maximize aria-hidden /> Ajuster
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Glissez le fond pour vous déplacer, Ctrl et la molette pour zoomer, les flèches pour aller
        d'un élément à l'autre. Un trait plein va d'un workflow qui émet un événement à ceux qu'il
        lance ; un trait pointillé, à ceux qui l'attendent.
      </p>
    </div>
  );
}
