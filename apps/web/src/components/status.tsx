import type { RunStatus, StepRole } from "@repo/schemas";
import {
  Ban,
  CircleCheck,
  CircleDashed,
  CirclePause,
  CircleSlash,
  CircleX,
  Hourglass,
  Lock,
  LoaderCircle,
  type LucideIcon,
  Moon,
  Send,
  SquareFunction,
  Undo2,
} from "lucide-react";

import { useChanged } from "#src/lib/changes";
import { own, roleOf, runStatus, STEP_ROLE, stepStatus, type Tone } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

// A status reads by its icon and its word as much as by its colour: never the colour alone. A
// status is looked up as an own key: a step status is any string the project sends.

const RUN_ICON: Record<RunStatus, LucideIcon> = {
  pending: CircleDashed,
  running: LoaderCircle,
  sleeping: Moon,
  waiting: Hourglass,
  paused: CirclePause,
  blocked: Lock,
  completed: CircleCheck,
  failed: CircleX,
  cancelled: Ban,
};

/** The colours of each status, from the theme: its text, its tint (a pill), its fill (a bar). */
const STATUS_CLASS: Record<string, { text: string; tint: string; fill: string }> = {
  pending: { text: "text-status-pending", tint: "bg-status-pending/12", fill: "bg-status-pending" },
  running: { text: "text-status-running", tint: "bg-status-running/14", fill: "bg-status-running" },
  sleeping: {
    text: "text-status-sleeping",
    tint: "bg-status-sleeping/14",
    fill: "bg-status-sleeping",
  },
  waiting: { text: "text-status-waiting", tint: "bg-status-waiting/14", fill: "bg-status-waiting" },
  paused: { text: "text-status-paused", tint: "bg-status-paused/14", fill: "bg-status-paused" },
  // Stuck until its code comes back: it reads as a failure, which it becomes if no one acts.
  blocked: { text: "text-status-failed", tint: "bg-status-failed/14", fill: "bg-status-failed" },
  completed: {
    text: "text-status-completed",
    tint: "bg-status-completed/14",
    fill: "bg-status-completed",
  },
  failed: { text: "text-status-failed", tint: "bg-status-failed/14", fill: "bg-status-failed" },
  cancelled: {
    text: "text-status-cancelled",
    tint: "bg-status-cancelled/14",
    fill: "bg-status-cancelled",
  },
  skipped: {
    text: "text-status-cancelled",
    tint: "bg-status-cancelled/14",
    fill: "bg-status-cancelled",
  },
};

/** A status it does not know reads in the colours of the text around it. */
const UNKNOWN = { text: "", tint: "bg-muted", fill: "bg-muted-foreground" };

/** The colours of a status, run or step, from the theme. */
export function statusClass(status: string) {
  return own(STATUS_CLASS, status) ?? UNKNOWN;
}

/** The text colour of each status a page names itself: `STATUS_TEXT.failed`. */
export const STATUS_TEXT = Object.fromEntries(
  Object.entries(STATUS_CLASS).map(([status, { text }]) => [status, text]),
) as Record<RunStatus | "skipped", string>;

/** The surface of a sentence in a tone: a diagnosis, a notice. */
export const TONE_SURFACE: Record<Tone, string> = {
  neutral: "bg-muted/60",
  info: "bg-status-running/10",
  warning: "bg-status-waiting/12",
  danger: "bg-status-failed/12",
  success: "bg-status-completed/12",
};

/**
 * Turns only where something is read again while the viewer looks (`live`): the run of the page,
 * the step that moves. Elsewhere, « En cours » is said by its icon, its colour and its word, at rest.
 */
const spin = (live: boolean) => live && "motion-safe:animate-spin-slow";

/**
 * The icon of a status, in its colour: `icon`, looked up by its caller, or a dashed circle for a
 * status it does not know. Hidden from a screen reader beside the word of its status, or named by
 * `aria-label` alone.
 */
function StatusIcon({
  icon: Icon = CircleDashed,
  status,
  live,
  className,
  ...name
}: {
  icon: LucideIcon | undefined;
  status: string;
  live: boolean;
  className: string | undefined;
} & ({ "aria-hidden": true } | { role: "img"; "aria-label": string })) {
  return (
    <Icon
      {...name}
      className={cn(
        "size-4 shrink-0",
        statusClass(status).text,
        status === "running" && spin(live),
        className,
      )}
    />
  );
}

export function RunStatusIcon({
  status,
  live = false,
  className,
}: {
  status: string;
  live?: boolean;
  className?: string;
}) {
  return (
    <StatusIcon
      icon={own(RUN_ICON, status)}
      status={status}
      live={live}
      className={className}
      aria-hidden
    />
  );
}

/**
 * The status of a run: its icon and its word, in its colour. In the middle of the line it sits on
 * (an inline flex box takes its baseline from the bottom of its icon, which would lift it), and cut
 * with an ellipsis of its own when its column is narrow.
 */
export function RunStatusLabel({ status, className }: { status: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 align-middle whitespace-nowrap",
        statusClass(status).text,
        className,
      )}
    >
      <RunStatusIcon status={status} />
      <span className="min-w-0 truncate">{runStatus(status).label}</span>
    </span>
  );
}

/**
 * The same, on a tint: in a heading or a card. `live` while the run is read again. A status that a
 * read changes settles in (a short fade and scale, a fade alone with less motion); key it by run,
 * so that another run is not taken for a change.
 */
export function RunStatusPill({ status, live = false }: { status: string; live?: boolean }) {
  const { text, tint } = statusClass(status);
  const changed = useChanged(status);
  return (
    <span
      data-changed={changed || undefined}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1.5 text-xs font-medium whitespace-nowrap data-changed:animate-settle",
        text,
        tint,
      )}
    >
      <RunStatusIcon status={status} live={live} className="size-3.5" />
      {runStatus(status).label}
    </span>
  );
}

const STEP_ICON: Record<string, LucideIcon> = {
  pending: CircleDashed,
  running: LoaderCircle,
  completed: CircleCheck,
  failed: CircleX,
  skipped: CircleSlash,
};

export function StepStatusIcon({
  status,
  live = false,
  className,
}: {
  status: string;
  live?: boolean;
  className?: string;
}) {
  return (
    <StatusIcon
      icon={own(STEP_ICON, status)}
      status={status}
      live={live}
      className={className}
      role="img"
      aria-label={stepStatus(status).label}
    />
  );
}

const ROLE_ICON: Record<StepRole, LucideIcon> = {
  step: SquareFunction,
  sleep: Moon,
  wait: Hourglass,
  emit: Send,
  undo: Undo2,
};

export function StepRoleIcon({
  step,
}: {
  step: { key: string; kind: string; role?: StepRole | undefined };
}) {
  const role = roleOf(step);
  const Icon = ROLE_ICON[role];
  return (
    <Icon
      role="img"
      aria-label={STEP_ROLE[role]}
      className="size-3.5 shrink-0 text-muted-foreground"
    />
  );
}
