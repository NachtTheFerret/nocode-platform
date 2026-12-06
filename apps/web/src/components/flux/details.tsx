import { Link } from "@tanstack/react-router";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, X } from "lucide-react";
import { useEffect, useRef } from "react";

import type { EnvironmentHealth } from "#src/api/generated/api.schemas";
import { lookOf } from "#src/components/sidebar-place";
import { STATUS_TEXT } from "#src/components/status";
import { Time } from "#src/components/time";
import { Button, buttonVariants } from "#src/components/ui/button";
import { DrawerEdge, useDrawerWidth } from "#src/components/ui/drawer-edge";
import { Kbd } from "#src/components/ui/kbd";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { lastUpOf } from "#src/lib/environment";
import { countOf, formatCount } from "#src/lib/format";
import {
  applicationLink,
  databaseLink,
  type EnvironmentPlace,
  runsLink,
  workflowLink,
} from "#src/lib/links";
import { cn } from "#src/lib/utils";

import type { FluxChoice, FluxGraph, FluxRow } from "./graph";

/** The « Déplacer » buttons of a box: what a drag does, without one (WCAG 2.5.7). */
const NUDGES = [
  { label: "Déplacer vers la gauche", Icon: ArrowLeft, dx: -1, dy: 0 },
  { label: "Déplacer vers le haut", Icon: ArrowUp, dx: 0, dy: -1 },
  { label: "Déplacer vers le bas", Icon: ArrowDown, dx: 0, dy: 1 },
  { label: "Déplacer vers la droite", Icon: ArrowRight, dx: 1, dy: 0 },
] as const;

/** A workflow, its application and its trigger, on one line of a list. */
function RowLine({ row, place }: { row: FluxRow; place: EnvironmentPlace }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <Link
        {...runsLink(place, { workflow: row.slug })}
        className={cn("hit-area font-mono text-[0.8rem]", textLink)}
      >
        {row.slug}
      </Link>
      <span className="text-xs text-muted-foreground">
        {row.application.name} · {row.trigger}
      </span>
      {row.failed > 0 && (
        <span className={cn("text-xs", STATUS_TEXT.failed)}>{countOf(row.failed, "échec")}</span>
      )}
    </li>
  );
}

function Group({
  title,
  rows,
  place,
}: {
  title: string;
  rows: FluxRow[];
  place: EnvironmentPlace;
}) {
  // An empty group is left out, never « aucun ».
  if (rows.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <RowLine key={row.key} row={row} place={place} />
        ))}
      </ul>
    </div>
  );
}

/** The page of what is chosen, where it has one: an event has none. */
export function pageOf(place: EnvironmentPlace, choice: FluxChoice | undefined) {
  switch (choice?.kind) {
    case "database":
      return databaseLink(place);
    case "application":
      return applicationLink(place, choice.application.slug);
    case "workflow":
      return workflowLink(place, choice.row.slug);
    default:
      return undefined;
  }
}

/**
 * What is chosen, over the canvas: a workflow (its trigger, its emissions, its runs), an
 * application (its workflows, what it emits and listens to, its figures), an event (what emits,
 * starts and waits for it), the database. Its page, where it has one, on Enter.
 */
export function FluxPanel({
  graph,
  choice,
  health,
  failed,
  place,
  onClose,
  onNudge,
}: {
  graph: FluxGraph;
  /** What is chosen, or nothing: a choice no longer in the Flux. */
  choice: FluxChoice | undefined;
  health: EnvironmentHealth;
  /** The last check of the environment failed: its states are no longer known to hold. */
  failed: boolean;
  place: EnvironmentPlace;
  onClose: () => void;
  /** Moves the chosen box by a step, where it is a box. */
  onNudge?: (dx: number, dy: number) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const size = useDrawerWidth("flux");
  const key = choice?.key;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [key]);

  let kind = "";
  let title = "";
  let body: React.ReactNode = null;
  const open = pageOf(place, choice);
  let runs: ReturnType<typeof runsLink> | undefined;

  if (choice?.kind === "database") {
    kind = "Base de données";
    title = "Base de données";
    const up = lastUpOf(health);
    body = (
      <div className="flex flex-col gap-3 text-sm">
        <p>
          Utilisée par{" "}
          {graph.boxes
            .filter((box) => box.kind === "api")
            .map((box) => box.application!.name)
            .join(", ")}
          .
        </p>
        {up?.outbox && (
          <p>
            {countOf(up.outbox.pending, "émission en attente", "émissions en attente")}
            {up.outbox.oldest && (
              <>
                , depuis <Time value={up.outbox.oldest} />
              </>
            )}
            .
          </p>
        )}
        {(up?.overdue?.workflows ?? []).map((item) => (
          <p key={item.slug}>
            <span className="font-mono">{item.slug}</span> devait reprendre{" "}
            <Time value={item.oldest} />.
          </p>
        ))}
      </div>
    );
  } else if (choice?.kind === "application") {
    const { box, application } = choice;
    kind = application.type === "web" ? "Application · Web" : "Application · API";
    title = application.name;
    const mine = health.applications.find((item) => item.applicationId === application.id);
    const look = lookOf(true, mine, failed);
    const emitted = [...new Set(box.rows.flatMap((row) => row.emits))];
    const heard = [...new Set(box.rows.flatMap((row) => (row.listens ? [row.listens] : [])))];
    const http = box.rows.filter((row) => row.http).length;
    const byEvent = box.rows.filter((row) => row.listens).length;
    body = (
      <div className="flex flex-col gap-3 text-sm">
        <p className={look.tone}>
          {look.short}
          {box.url && (
            <code className="ml-2 font-mono text-xs text-muted-foreground">{box.url}</code>
          )}
        </p>
        {box.kind === "api" && (
          <p>
            {countOf(box.rows.length, "workflow")}
            {box.rows.length > 0 &&
              ` : ${http} lancés par un appel HTTP, ${byEvent} par un événement.`}
          </p>
        )}
        {emitted.length > 0 && (
          <p>
            <span className="text-muted-foreground">Émet </span>
            <span className="font-mono">{emitted.join(", ")}</span>
          </p>
        )}
        {heard.length > 0 && (
          <p>
            <span className="text-muted-foreground">Écoute </span>
            <span className="font-mono">{heard.join(", ")}</span>
          </p>
        )}
        {mine?.figures?.recent && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">Lancés en 24 h</dt>
            <dd className="font-mono">{formatCount(mine.figures.recent.runs)}</dd>
            <dt className="text-muted-foreground">Échoués en 24 h</dt>
            <dd className={cn("font-mono", mine.figures.recent.failed > 0 && STATUS_TEXT.failed)}>
              {formatCount(mine.figures.recent.failed)}
            </dd>
            <dt className="text-muted-foreground">Runs actifs</dt>
            <dd className="font-mono">{formatCount(mine.figures.active)}</dd>
          </dl>
        )}
      </div>
    );
  } else if (choice?.kind === "workflow") {
    const { row } = choice;
    kind = `Workflow · ${row.application.name}`;
    title = row.slug;
    runs = runsLink(place, { workflow: row.slug });
    const starters = row.listens
      ? (graph.events.find((event) => event.name === row.listens)?.emitters ?? [])
      : [];
    body = (
      <div className="flex flex-col gap-3 text-sm">
        {row.name !== row.slug && <p className="text-muted-foreground">{row.name}</p>}
        <p>
          <span className="text-muted-foreground">Lancé par </span>
          {row.trigger}
          {starters.length > 0 &&
            `, émis par ${starters.map((item) => `${item.slug} (${item.application.name})`).join(", ")}`}
        </p>
        {row.emits.length > 0 && (
          <p>
            <span className="text-muted-foreground">Émet </span>
            <span className="font-mono">{row.emits.join(", ")}</span>
          </p>
        )}
        {row.waits.length > 0 && (
          <p>
            <span className="text-muted-foreground">Attend </span>
            <span className="font-mono">{row.waits.join(", ")}</span>
          </p>
        )}
        {row.disabled && <p className="text-muted-foreground">Désactivé.</p>}
        {row.late && <p className="text-status-waiting">En retard.</p>}
        {row.failed > 0 && (
          <p className={STATUS_TEXT.failed}>
            {countOf(row.failed, "échec")} en 24 h
            {row.lastFailedAt && (
              <>
                , dernier <Time value={row.lastFailedAt} />
              </>
            )}
            .
          </p>
        )}
      </div>
    );
  } else if (choice?.kind === "event") {
    const { event } = choice;
    kind = "Événement";
    title = event.name;
    body = (
      <div className="flex flex-col gap-3">
        {event.label && <p className="text-sm text-muted-foreground">{event.label}</p>}
        <Group title="Émis par" rows={event.emitters} place={place} />
        <Group title="Écouté par" rows={event.listeners} place={place} />
        <Group title="Attendu par" rows={event.waiters} place={place} />
      </div>
    );
  }

  return (
    <section
      aria-labelledby="flux-choice"
      className="absolute top-0 right-0 flex h-full w-[22.5rem] max-w-full flex-col border-l bg-popover shadow-lg"
      style={{ width: size.width }}
    >
      <DrawerEdge label="Largeur du détail" size={size} />
      <div className="flex items-start gap-2 border-b p-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-xs text-muted-foreground">{kind}</span>
          <h2
            ref={heading}
            id="flux-choice"
            tabIndex={-1}
            className="truncate font-mono text-base font-semibold outline-none"
          >
            {title}
          </h2>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Fermer" onClick={onClose}>
          <X aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3" data-scroll="">
        {body ?? <p className="text-sm text-muted-foreground">Ce choix n'est plus dans le flux.</p>}
      </div>
      {onNudge && body && (
        <div
          role="group"
          aria-labelledby="flux-move"
          className="flex items-center gap-1 border-t px-3 py-2"
        >
          <span id="flux-move" className="mr-auto text-xs text-muted-foreground">
            Déplacer la boîte
          </span>
          {NUDGES.map(({ label, Icon, dx, dy }) => (
            <Button
              key={label}
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              onClick={() => onNudge(dx, dy)}
            >
              <Icon aria-hidden />
            </Button>
          ))}
        </div>
      )}
      {(open || runs) && (
        // On a touch screen, room under its links for their targets of 44 px: the canvas cuts.
        <div className="flex flex-wrap items-center gap-2 border-t p-3 pointer-coarse:py-4">
          {open && (
            <Link {...open} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Ouvrir la page <Kbd>Entrée</Kbd>
            </Link>
          )}
          {runs && (
            <Link {...runs} className={cn("hit-area ml-auto text-xs", sentenceLink)}>
              Runs de {title}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The Flux as a list, for a phone and for whoever prefers it: a card per event (what emits,
 * starts and waits for it), then the other workflows, then the database.
 */
export function FluxList({ graph, place }: { graph: FluxGraph; place: EnvironmentPlace }) {
  const linked = new Set(
    graph.events.flatMap((event) =>
      [...event.emitters, ...event.listeners, ...event.waiters].map((row) => row.key),
    ),
  );
  const others = [...graph.rows.values()].filter((row) => !linked.has(row.key));
  const apis = graph.boxes.filter((box) => box.kind === "api");
  return (
    <div className="flex flex-col gap-3">
      {graph.events.map((event) => (
        <section
          key={event.name}
          aria-label={`Événement ${event.name}`}
          className="flex flex-col gap-2 rounded-xl border bg-card p-3"
        >
          <h2 className="font-mono text-sm font-semibold">{event.name}</h2>
          {event.label && <p className="text-xs text-muted-foreground">{event.label}</p>}
          <Group title="Émis par" rows={event.emitters} place={place} />
          <Group title="Écouté par" rows={event.listeners} place={place} />
          <Group title="Attendu par" rows={event.waiters} place={place} />
        </section>
      ))}
      {others.length > 0 && (
        <section
          aria-label="Autres workflows"
          className="flex flex-col gap-2 rounded-xl border bg-card p-3"
        >
          <h2 className="text-sm font-semibold">Autres workflows</h2>
          <ul className="flex flex-col gap-1">
            {others.map((row) => (
              <RowLine key={row.key} row={row} place={place} />
            ))}
          </ul>
        </section>
      )}
      {apis.length > 0 && (
        <section
          aria-label="Base de données"
          className="flex flex-col gap-1 rounded-xl border bg-card p-3"
        >
          <h2 className="text-sm font-semibold">
            <Link {...databaseLink(place)} className={cn("hit-area", textLink)}>
              Base de données
            </Link>
          </h2>
          <p className="text-xs text-muted-foreground">
            Utilisée par {apis.map((box) => box.application!.name).join(", ")}.
          </p>
        </section>
      )}
    </div>
  );
}
