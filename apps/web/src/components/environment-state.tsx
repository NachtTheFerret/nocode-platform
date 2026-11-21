import type { EnvironmentState, RunStatus } from "@repo/schemas";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { useListProjects } from "#src/api/generated/api";
import type { EnvironmentHealth } from "#src/api/generated/api.schemas";
import { RunStatusIcon, STATUS_TEXT } from "#src/components/status";
import { healthOf } from "#src/lib/environment";
import { formatCount, plural } from "#src/lib/format";
import { placeOf } from "#src/lib/links";
import { getPreferences, setPreferences } from "#src/lib/preferences";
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
 * The health of an environment as the line of a card says it: its runs when its reader read them,
 * else what its first application that does not answer says; « none » with no API deployed.
 */
function stateOf(health: EnvironmentHealth | undefined): EnvironmentState | "none" | undefined {
  if (!health) {
    return undefined;
  }
  const environment = health.environment;
  if (environment.state === "none") {
    return "none";
  }
  if (environment.state === "up") {
    return { ...environment, state: "up" };
  }
  const first = health.applications.find((application) => application.state !== "up");
  return first && first.state !== "up"
    ? { state: first.state, message: first.message ?? environment.message }
    : { state: "unreachable", message: environment.message };
}

/**
 * The state of an environment in a line, from its last check (`isError` when it failed): its
 * problem, or its active runs and its failures of the last hours; no runs to tell with no API
 * deployed. Only what needs a look: runs that went well are not counted.
 */
export function EnvironmentStateLine({
  health,
  isError,
  className,
}: {
  health: EnvironmentHealth | undefined;
  isError: boolean;
  className?: string;
}) {
  const found = stateOf(health);
  if (found === "none" && !isError) {
    return (
      <span className={cn("text-sm text-muted-foreground", className)}>Aucune API déployée</span>
    );
  }
  const state = found === "none" ? undefined : found;
  const look = healthOf({ data: state, isError });
  if (look.kind !== "up" || state?.state !== "up") {
    return (
      <span
        className={cn(
          "text-sm",
          look.tone === "danger" ? "text-status-failed" : "text-muted-foreground",
          className,
        )}
      >
        {look.text}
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
 * Writes the address again with the identifier of what it names by its id (a link of before
 * identifiers): `param` becomes `slug` once `ref`, what the address gives, is found under another.
 */
function useIdentifierInAddress(
  param: "project" | "environment",
  ref: string,
  slug: string | undefined,
) {
  const navigate = useNavigate();
  const other = slug !== undefined && slug !== ref ? slug : undefined;
  useEffect(() => {
    if (other) {
      void navigate({
        to: ".",
        params: (previous: Record<string, string>) => ({ ...previous, [param]: other }),
        search: (previous: object) => previous,
        replace: true,
      } as never);
    }
  }, [navigate, param, other]);
}

/**
 * The project of a page, by the identifier of its address, from the list the sidebar reads too;
 * `missing` once that list is read without it. An id in its place (a link of before identifiers)
 * finds it too, and the address is written again with its identifier.
 */
export function useProjectOf(projectRef: string) {
  const projects = useListProjects();
  const project = projects.data?.projects.find(
    (candidate) => candidate.slug === projectRef || candidate.id === projectRef,
  );
  useIdentifierInAddress("project", projectRef, project?.slug);
  return { projects, project, missing: projects.data !== undefined && !project };
}

/**
 * The project and the environment of a page, by the identifiers of its address, and its place
 * (identifiers and ids); `missing` once the list is read without the environment. Ids in their
 * place find them too, and the address is written again with their identifiers.
 */
export function usePlace(projectRef: string, environmentRef: string) {
  const { projects, project } = useProjectOf(projectRef);
  const environment = project?.environments.find(
    (candidate) => candidate.slug === environmentRef || candidate.id === environmentRef,
  );
  useIdentifierInAddress("environment", environmentRef, environment?.slug);
  // The place visited last, which the sidebar of a page with none shows.
  const visited = project && environment ? `${project.slug} ${environment.slug}` : undefined;
  useEffect(() => {
    if (project && environment) {
      const last = getPreferences().lastPlace;
      if (last?.project !== project.slug || last.environment !== environment.slug) {
        setPreferences({ lastPlace: { project: project.slug, environment: environment.slug } });
      }
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the place, by its identifiers
  }, [visited]);
  return {
    projects,
    project,
    environment,
    place: project && environment ? placeOf(project, environment) : undefined,
    missing: projects.data !== undefined && !environment,
  };
}
