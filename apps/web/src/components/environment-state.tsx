import type { RunStatus } from "@repo/schemas";

import { useCheckEnvironment, useListProjects } from "#src/api/generated/api";
import type { EnvironmentState } from "#src/api/generated/api.schemas";
import { RunStatusIcon, STATUS_TEXT } from "#src/components/status";
import { healthOf } from "#src/lib/environment";
import { formatCount, plural } from "#src/lib/format";
import { POLL_MS } from "#src/lib/polling";
import { cn } from "#src/lib/utils";

/** The runs that need someone to look at them, first. */
const COUNTED: { status: RunStatus; label: (n: number) => string }[] = [
  { status: "running", label: (n) => `${formatCount(n)} en cours` },
  { status: "waiting", label: (n) => `${formatCount(n)} en attente d'un événement` },
  { status: "sleeping", label: (n) => `${formatCount(n)} en sommeil` },
  { status: "paused", label: (n) => `${formatCount(n)} en pause` },
  { status: "pending", label: (n) => `${formatCount(n)} en file` },
];

/**
 * How an environment is doing, read every 10 s: the sidebar, the home page, the project page and
 * the overview ask with the same options, so one query serves them all. `healthOf` says it.
 */
export function useEnvironmentState(projectId: string, environmentId: string) {
  return useCheckEnvironment(projectId, environmentId, {
    query: { refetchInterval: POLL_MS.environment },
  });
}

/**
 * The state of an environment in a line: its problem, or its active runs and its failures of the
 * last hours. Only what needs a look: runs that went well are not counted.
 */
export function EnvironmentStateLine({
  state,
  isError,
  className,
}: {
  state: EnvironmentState | undefined;
  isError: boolean;
  className?: string;
}) {
  const health = healthOf({ data: state, isError });
  if (health.kind !== "up" || state?.state !== "up") {
    return (
      <span
        className={cn(
          "text-sm",
          health.tone === "danger" ? "text-status-failed" : "text-muted-foreground",
          className,
        )}
      >
        {health.text}
      </span>
    );
  }
  const counts = COUNTED.filter(({ status }) => (state.runs[status] ?? 0) > 0);
  const failed = state.recent?.failed ?? state.runs.failed ?? 0;
  // Each count on the baseline of its text, its icon in the middle: the line takes the baseline of
  // its first count, which a list beside it lines up with.
  return (
    <span className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-sm", className)}>
      {failed > 0 && (
        <span className={cn("inline-flex items-baseline gap-1", STATUS_TEXT.failed)}>
          <RunStatusIcon status="failed" className="self-center" />
          {state.recent
            ? `${formatCount(failed)} ${plural(failed, "échoué")} en ${state.recent.hours} h`
            : `${formatCount(failed)} ${plural(failed, "échoué")}`}
        </span>
      )}
      {counts.map(({ status, label }) => (
        <span key={status} className={cn("inline-flex items-baseline gap-1", STATUS_TEXT[status])}>
          <RunStatusIcon status={status} className="self-center" />
          {label(state.runs[status] ?? 0)}
        </span>
      ))}
      {failed === 0 && counts.length === 0 && (
        <span className="text-muted-foreground">Rien en cours, rien en échec</span>
      )}
    </span>
  );
}

/**
 * The project and the environment of a page, from the list the sidebar reads too; `missing` once
 * that list is read without the environment.
 */
export function useEnvironmentOf(projectId: string, environmentId: string) {
  const projects = useListProjects();
  const project = projects.data?.projects.find((candidate) => candidate.id === projectId);
  const environment = project?.environments.find((candidate) => candidate.id === environmentId);
  return { projects, project, environment, missing: projects.data !== undefined && !environment };
}
