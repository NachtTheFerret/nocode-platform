import type { RunStatus, StepRole } from "@repo/schemas";
import {
  Ban,
  CircleCheck,
  CircleDashed,
  CirclePause,
  CircleSlash,
  CircleX,
  Hourglass,
  LoaderCircle,
  type LucideIcon,
  Moon,
  Send,
  SquareFunction,
  Undo2,
} from "lucide-react";

import { roleOf, runStatus, STEP_ROLE, STEP_STATUS } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

// A status reads by its icon and its word as much as by its colour: never the colour alone.

const RUN_ICON: Record<RunStatus, LucideIcon> = {
  pending: CircleDashed,
  running: LoaderCircle,
  sleeping: Moon,
  waiting: Hourglass,
  paused: CirclePause,
  completed: CircleCheck,
  failed: CircleX,
  cancelled: Ban,
};

/** The text colour of each status, from the theme. */
export const STATUS_TEXT: Record<string, string> = {
  pending: "text-status-pending",
  running: "text-status-running",
  sleeping: "text-status-sleeping",
  waiting: "text-status-waiting",
  paused: "text-status-paused",
  completed: "text-status-completed",
  failed: "text-status-failed",
  cancelled: "text-status-cancelled",
  skipped: "text-status-cancelled",
};

const STATUS_FILL: Record<string, string> = {
  pending: "bg-status-pending/12",
  running: "bg-status-running/14",
  sleeping: "bg-status-sleeping/14",
  waiting: "bg-status-waiting/14",
  paused: "bg-status-paused/14",
  completed: "bg-status-completed/14",
  failed: "bg-status-failed/14",
  cancelled: "bg-status-cancelled/14",
  skipped: "bg-status-cancelled/14",
};

/** The colour of a status for a bar or a dot, from the theme. */
export const STATUS_BG: Record<string, string> = {
  pending: "bg-status-pending",
  running: "bg-status-running",
  sleeping: "bg-status-sleeping",
  waiting: "bg-status-waiting",
  paused: "bg-status-paused",
  completed: "bg-status-completed",
  failed: "bg-status-failed",
  cancelled: "bg-status-cancelled",
  skipped: "bg-status-cancelled",
};

export function RunStatusIcon({ status, className }: { status: string; className?: string }) {
  const Icon = RUN_ICON[status as RunStatus] ?? CircleDashed;
  return (
    <Icon
      aria-hidden
      className={cn(
        "size-4 shrink-0",
        STATUS_TEXT[status],
        status === "running" && "motion-safe:animate-spin motion-safe:[animation-duration:2.4s]",
        className,
      )}
    />
  );
}

/** The status of a run: its icon and its word, in its colour. */
export function RunStatusLabel({ status, className }: { status: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap",
        STATUS_TEXT[status],
        className,
      )}
    >
      <RunStatusIcon status={status} />
      <span>{runStatus(status).label}</span>
    </span>
  );
}

/** The same, on a tint: in a heading or a card. */
export function RunStatusPill({ status }: { status: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1.5 text-xs font-medium whitespace-nowrap",
        STATUS_TEXT[status],
        STATUS_FILL[status],
      )}
    >
      <RunStatusIcon status={status} className="size-3.5" />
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

export function StepStatusIcon({ status, className }: { status: string; className?: string }) {
  const Icon = STEP_ICON[status] ?? CircleDashed;
  return (
    <Icon
      role="img"
      aria-label={STEP_STATUS[status]?.label ?? status}
      className={cn(
        "size-4 shrink-0",
        STATUS_TEXT[status],
        status === "running" && "motion-safe:animate-spin motion-safe:[animation-duration:2.4s]",
        className,
      )}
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
  className,
}: {
  step: { key: string; kind: string; role?: StepRole | undefined };
  className?: string;
}) {
  const role = roleOf(step);
  const Icon = ROLE_ICON[role];
  return (
    <Icon
      role="img"
      aria-label={STEP_ROLE[role]}
      className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
    />
  );
}
