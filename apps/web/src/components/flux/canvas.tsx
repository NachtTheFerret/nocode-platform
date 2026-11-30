import { Dialog } from "@base-ui/react/dialog";
import { Ban, Database, Hourglass, LayoutGrid, Maximize, Minus, Plus } from "lucide-react";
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
import { DialogShell } from "#src/components/ui/dialog";
import { Status } from "#src/components/ui/status";
import { PLACE_ICON } from "#src/lib/appearance";
import { handOffFocus } from "#src/lib/focus";
import { countOf } from "#src/lib/format";
import { COARSE } from "#src/lib/media";
import { cn } from "#src/lib/utils";

import { eventKey, type FluxBox, type FluxGraph, type Related } from "./graph";
import type { FluxLayout } from "./layout";

const MIN = 0.3;
const MAX = 2;
/** Under this, the boxes say their slugs and states only: their triggers would not read. */
const COMPACT = 0.85;
/** A step of Shift and an arrow, or of a « Déplacer » button. */
const NUDGE = 16;
/** The size of the minimap. */
const MAP = { w: 216, h: 96 };
/** The width of canvas the minimap needs beside the bar of the zoom (and « Réorganiser »). */
const MAP_ROOM = 600;

interface View {
  x: number;
  y: number;
  scale: number;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Where a box at `rect` goes by `dx` and `dy` steps of Shift and an arrow, or of « Déplacer ». */
export const nudged = (rect: { x: number; y: number }, dx: number, dy: number) => ({
  x: rect.x + dx * NUDGE,
  y: rect.y + dy * NUDGE,
});

/**
 * The item that Tab reaches: the first of `candidates` that is drawn (a box, a row of one, an event
 * with its oval). A key that names nothing drawn, an old `?sel`, would leave the canvas without one.
 */
function tabStopOf(graph: FluxGraph, layout: FluxLayout, candidates: (string | undefined)[]) {
  const drawn = (key: string) =>
    layout.boxes.has(key) ||
    layout.rows.has(key) ||
    graph.events.some((event) => eventKey(event.name) === key && layout.ovals.has(event.name));
  return candidates.find((key) => key !== undefined && drawn(key));
}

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
  onMove,
  onReorganize,
  unsaved = false,
  onRetry,
  unread = false,
  reloading = false,
  onReload,
  children,
}: {
  graph: FluxGraph;
  layout: FluxLayout;
  health: EnvironmentHealth;
  /** The last check of the environment failed: its states are no longer known to hold. */
  failed: boolean;
  selection: string | undefined;
  related: Related | undefined;
  onSelect: (key: string | undefined) => void;
  /** Enter on what is already chosen: its page, where it has one. */
  onOpen: (key: string) => void;
  /** A box moved by the viewer, to where its top left corner now is. */
  onMove?: (box: FluxBox, at: { x: number; y: number }) => void;
  /** The layout of the boxes forgotten: they go back where the Flux puts them. */
  onReorganize?: () => void;
  /** The last move could not be saved. */
  unsaved?: boolean;
  onRetry?: () => void;
  /** The layout kept for the project could not be read: the boxes are where the Flux puts them. */
  unread?: boolean;
  /** That layout is being read again. */
  reloading?: boolean;
  onReload?: () => void;
  /** The panel of the choice, over the canvas. */
  children?: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const fitted = useRef(false);
  const [asking, setAsking] = useState(false);
  const adjust = useRef<HTMLButtonElement>(null);
  // The notice of a layout not read goes once it is read, with the focus maybe on its button:
  // « Ajuster » takes it, as when « Réorganiser » goes.
  const handBack = useCallback(
    (element: HTMLElement | null) => () => {
      if (element) {
        handOffFocus(element, () => adjust.current);
      }
    },
    [],
  );
  // The size of the canvas, for the minimap: what of the Flux it shows.
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const element = host.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fit = useCallback(() => {
    const box = host.current?.getBoundingClientRect();
    if (!box || box.width === 0) {
      return;
    }
    // A touch screen keeps its targets of 44 px: its first view is never under 100 %.
    const coarse = matchMedia(COARSE).matches;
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

  const content = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const down = (event: PointerEvent<HTMLDivElement>) => {
    // The background only: a box, a row or an oval is chosen, not dragged; the bar, the minimap and
    // the panel over the canvas keep their clicks, which a capture would send to the canvas.
    const target = event.target as HTMLElement;
    const background =
      target === event.currentTarget ||
      (content.current?.contains(target) && !target.closest("[data-flux-item]"));
    if (!background) {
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

  // Arrows go from one thing to the next in reading order; one of them takes Tab. Escape lets go of
  // the choice from anywhere in the canvas; from its panel, which goes with it, the focus goes back
  // to what was chosen.
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(host.current?.querySelectorAll<HTMLElement>("[data-flux-item]") ?? [])];
    if (event.key === "Escape") {
      if (selection) {
        if ((event.target as HTMLElement).closest("[data-flux-panel]")) {
          (
            items.find((element) => element.dataset.fluxItem === selection) ??
            items.find((element) => element.tabIndex === 0)
          )?.focus();
        }
        onSelect(undefined);
      }
      return;
    }
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) {
      return;
    }
    const arrow = ARROWS[event.key];
    if (arrow && event.shiftKey) {
      const box = graph.boxes.find((candidate) => candidate.key === items[at]!.dataset.fluxItem);
      const rect = box ? layout.boxes.get(box.key) : undefined;
      if (box && rect && onMove) {
        event.preventDefault();
        onMove(box, nudged(rect, arrow[0], arrow[1]));
      }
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
  };
  const [roving, setRoving] = useState<string | undefined>(undefined);
  const tabStop = tabStopOf(graph, layout, [roving, selection, graph.boxes[0]?.key]);

  const compact = view.scale < COMPACT;
  const lit = (key: string | undefined, kind: "rows" | "boxes" | "events") =>
    !related || (key !== undefined && related[kind].has(key));
  const item = (key: string) => ({
    "data-flux-item": key,
    "aria-pressed": selection === key,
    tabIndex: tabStop === key ? 0 : -1,
    onFocus: () => setRoving(key),
    onClick: () => {
      if (dragged.current) {
        dragged.current = false;
        return;
      }
      if (selection === key) {
        onOpen(key);
      } else {
        onSelect(key);
      }
    },
  });
  const grab = useRef<{
    id: number;
    box: FluxBox;
    x: number;
    y: number;
    from: { x: number; y: number };
    moved: boolean;
  } | null>(null);
  // A drag ends with a click on the header it started on: that click chooses nothing.
  const dragged = useRef(false);
  const header = (box: FluxBox) => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      dragged.current = false;
      const rect = layout.boxes.get(box.key);
      if (!onMove || !rect || event.button !== 0) {
        return;
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      grab.current = {
        id: event.pointerId,
        box,
        x: event.clientX,
        y: event.clientY,
        from: { x: rect.x, y: rect.y },
        moved: false,
      };
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      const current = grab.current;
      if (!current || current.id !== event.pointerId) {
        return;
      }
      const [dx, dy] = [event.clientX - current.x, event.clientY - current.y];
      if (!current.moved && Math.hypot(dx, dy) < 4) {
        return;
      }
      current.moved = true;
      onMove?.(current.box, {
        x: current.from.x + dx / view.scale,
        y: current.from.y + dy / view.scale,
      });
    },
    onPointerUp: () => {
      dragged.current = grab.current?.moved ?? false;
      grab.current = null;
    },
    onPointerCancel: () => {
      grab.current = null;
    },
  });
  const healthOf = (applicationId: string) =>
    health.applications.find((candidate) => candidate.applicationId === applicationId);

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
          ref={content}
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
                  {...header(box)}
                  className={cn(
                    "flex h-10 shrink-0 items-center gap-2 rounded-t-lg border-b px-3 text-left text-sm font-medium outline-none hover:bg-row-hover focus-visible:inset-ring-2 focus-visible:inset-ring-ring pointer-coarse:h-11",
                    onMove && "cursor-grab active:cursor-grabbing",
                  )}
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

        {/* The panel, where Escape gives the focus back to the canvas: no box, its parts over it. */}
        <div data-flux-panel="" className="contents">
          {children}
        </div>

        {size.w >= MAP_ROOM &&
          (!selection || size.w >= MAP_ROOM + 360) &&
          (layout.width * view.scale > size.w + 1 || layout.height * view.scale > size.h + 1) && (
            <Minimap
              layout={layout}
              view={view}
              size={size}
              beside={selection !== undefined}
              onCenter={(x, y) =>
                setView((current) => ({
                  ...current,
                  x: size.w / 2 - x * current.scale,
                  y: size.h / 2 - y * current.scale,
                }))
              }
            />
          )}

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
          <Button ref={adjust} type="button" variant="ghost" size="sm" onClick={fit}>
            <Maximize aria-hidden /> Ajuster
          </Button>
          {onReorganize && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setAsking(true)}>
              <LayoutGrid aria-hidden /> Réorganiser
            </Button>
          )}
        </div>
      </div>
      <Status>
        {unread && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-status-waiting">
            La disposition des boîtes n'a pas pu être lue : elles sont à la place que le flux leur
            donne, et ne se déplacent pas.
            {onReload && (
              <Button
                ref={handBack}
                type="button"
                variant="outline"
                size="sm"
                disabled={reloading}
                onClick={onReload}
              >
                {reloading ? "Nouvel essai…" : "Réessayer"}
              </Button>
            )}
          </p>
        )}
        {unsaved && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            Disposition non enregistrée
            {onRetry && (
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                Réessayer
              </Button>
            )}
          </p>
        )}
      </Status>
      <p className="text-xs text-muted-foreground">
        Glissez le fond pour vous déplacer, une boîte par son titre pour la placer, Ctrl et la
        molette pour zoomer. Les flèches vont d'un élément à l'autre ; Maj et les flèches déplacent
        une boîte. Un trait plein va d'un workflow qui émet un événement à ceux qu'il lance ; un
        trait pointillé, à ceux qui l'attendent.
      </p>
      <DialogShell
        alert
        open={asking}
        onOpenChange={setAsking}
        className="max-w-[27.5rem] p-5"
        finalFocus={adjust}
      >
        <div className="flex flex-col gap-4">
          <Dialog.Title className="text-base font-semibold">Réorganiser le flux ?</Dialog.Title>
          <Dialog.Description className="text-sm">
            Votre disposition sera remplacée : chaque boîte reprend la place que le flux lui donne,
            dans tous les environnements du projet.
          </Dialog.Description>
          <div className="flex justify-end gap-2">
            <Dialog.Close render={<Button variant="ghost" />}>Annuler</Dialog.Close>
            <Button
              onClick={() => {
                setAsking(false);
                onReorganize?.();
              }}
            >
              Réorganiser
            </Button>
          </div>
        </div>
      </DialogShell>
    </div>
  );
}

/** The direction of each arrow key, in steps of x and y. */
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * The whole Flux, small, and what of it the canvas shows: a click there centres the view on that
 * point. Shown when the Flux does not fit, for a pointer: the keyboard has the arrows and « Ajuster ».
 */
function Minimap({
  layout,
  view,
  size,
  beside,
  onCenter,
}: {
  layout: FluxLayout;
  view: View;
  size: { w: number; h: number };
  /** Left of the panel of a choice. */
  beside: boolean;
  onCenter: (x: number, y: number) => void;
}) {
  const ratio = Math.min(MAP.w / layout.width, MAP.h / layout.height);
  const shown = {
    x: (-view.x / view.scale) * ratio,
    y: (-view.y / view.scale) * ratio,
    w: (size.w / view.scale) * ratio,
    h: (size.h / view.scale) * ratio,
  };
  return (
    <svg
      aria-hidden
      data-flux-minimap=""
      width={MAP.w}
      height={MAP.h}
      className={cn(
        "absolute bottom-3 cursor-pointer rounded-md border bg-popover shadow-sm",
        beside ? "right-[23.25rem]" : "right-3",
      )}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        onCenter((event.clientX - box.left) / ratio, (event.clientY - box.top) / ratio);
      }}
    >
      {[...layout.boxes.values()].map((rect, index) => (
        <rect
          key={index}
          x={rect.x * ratio}
          y={rect.y * ratio}
          width={rect.w * ratio}
          height={rect.h * ratio}
          rx={1.5}
          className="fill-muted stroke-border"
        />
      ))}
      <rect
        x={shown.x}
        y={shown.y}
        width={shown.w}
        height={shown.h}
        className="fill-primary/10 stroke-primary"
        strokeWidth={1}
      />
    </svg>
  );
}
