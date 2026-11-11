import type { RunStatus } from "@repo/schemas";

import { useCheckEnvironment, useListProjects } from "#src/api/generated/api";
import type { EnvironmentState } from "#src/api/generated/api.schemas";
import { STATE_INTERVAL_MS } from "#src/components/app-sidebar";
import { RunStatusIcon, STATUS_TEXT } from "#src/components/status";
import { PROBLEM } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** The runs that need someone to look at them, first. */
const COUNTED: { status: RunStatus; label: (n: number) => string }[] = [
  { status: "running", label: (n) => `${n} en cours` },
  { status: "waiting", label: (n) => `${n} en attente d'un événement` },
  { status: "sleeping", label: (n) => `${n} en sommeil` },
  { status: "paused", label: (n) => `${n} en pause` },
  { status: "pending", label: (n) => `${n} en file` },
];

/** How an environment is doing, read every 10 s, as the sidebar reads it (one query for both). */
export function useEnvironmentState(projectId: string, environmentId: string) {
  return useCheckEnvironment(projectId, environmentId, {
    query: { refetchInterval: STATE_INTERVAL_MS },
  });
}

/**
 * The state of an environment in a line: its problem, or its active runs and its failures of the
 * last hours. Only what needs a look: runs that went well are not counted.
 */
export function EnvironmentStateLine({
  state,
  isPending,
  isError,
  className,
}: {
  state: EnvironmentState | undefined;
  isPending: boolean;
  isError: boolean;
  className?: string;
}) {
  // A failed check says so, whatever the previous one said.
  if (isError) {
    return (
      <span className={cn("text-sm text-status-failed", className)}>
        L'outil n'a pas pu vérifier cet environnement
      </span>
    );
  }
  if (isPending || !state) {
    return <span className={cn("text-sm text-muted-foreground", className)}>Vérification…</span>;
  }
  if (state.state !== "up") {
    return (
      <span className={cn("text-sm text-status-failed", className)}>{PROBLEM[state.state]}</span>
    );
  }
  const counts = COUNTED.filter(({ status }) => (state.runs[status] ?? 0) > 0);
  const failed = state.recent?.failed ?? state.runs.failed ?? 0;
  return (
    <span className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-sm", className)}>
      {failed > 0 && (
        <span className={cn("inline-flex items-center gap-1", STATUS_TEXT.failed)}>
          <RunStatusIcon status="failed" />
          {state.recent
            ? `${failed} ${failed > 1 ? "échoués" : "échoué"} en ${state.recent.hours} h`
            : `${failed} ${failed > 1 ? "échoués" : "échoué"}`}
        </span>
      )}
      {counts.map(({ status, label }) => (
        <span key={status} className={cn("inline-flex items-center gap-1", STATUS_TEXT[status])}>
          <RunStatusIcon status={status} />
          {label(state.runs[status] ?? 0)}
        </span>
      ))}
      {failed === 0 && counts.length === 0 && (
        <span className="text-muted-foreground">Rien en cours, rien en échec</span>
      )}
    </span>
  );
}

/** The project and the environment of a page, from the list the sidebar reads too. */
export function useEnvironmentOf(projectId: string, environmentId: string) {
  const projects = useListProjects();
  const project = projects.data?.projects.find((candidate) => candidate.id === projectId);
  const environment = project?.environments.find((candidate) => candidate.id === environmentId);
  return { projects, project, environment };
}
