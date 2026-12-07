import type { EnvironmentProblem, EnvironmentState, RunStatus } from "@repo/schemas";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { useListProjects } from "#src/api/generated/api";
import type { EnvironmentHealth } from "#src/api/generated/api.schemas";
import { type Health, healthOf } from "#src/lib/environment";
import { formatCount, plural } from "#src/lib/format";
import { placeOf } from "#src/lib/links";
import { getPreferences, setPreferences } from "#src/lib/preferences";

/** The runs that need someone to look at them, first. */
const COUNTED: { status: RunStatus; label: (n: number) => string }[] = [
  { status: "running", label: (n) => `${formatCount(n)} en cours` },
  { status: "waiting", label: (n) => `${formatCount(n)} en attente d'un événement` },
  { status: "sleeping", label: (n) => `${formatCount(n)} en sommeil` },
  { status: "paused", label: (n) => `${formatCount(n)} en pause` },
  { status: "pending", label: (n) => `${formatCount(n)} en file` },
];

/**
 * The health of an environment as the home page says it: its runs when its reader read them, else
 * what its first application that does not answer says; « none » with no API deployed.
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
 * How an environment is doing, from its last check, as a pill of the home page says it: a word,
 * an icon or a count on the pill, all of it in a sentence for its tooltip and a screen reader.
 */
export interface EnvironmentSummary {
  /** `none`: no API deployed, no runs to tell; the others as `healthOf` says them. */
  kind: "none" | Health["kind"];
  /** What does not answer, when that is it: it picks the icon. */
  problem: EnvironmentProblem | undefined;
  /** All of it in a sentence: « 3 échoués en 24 h, 2 en cours ». */
  text: string;
  /** Its runs that failed, in the last `hours` when it counts them so, else since its start. */
  failed: number;
  hours: number | undefined;
}

/**
 * The state of an environment, from its last check (`isError` when it failed): its problem, or
 * its failures of the last hours and its active runs; no runs to tell with no API deployed. Only
 * what needs a look: runs that went well are not counted.
 */
export function summaryOf(
  health: EnvironmentHealth | undefined,
  isError: boolean,
): EnvironmentSummary {
  const found = stateOf(health);
  if (found === "none" && !isError) {
    return {
      kind: "none",
      problem: undefined,
      text: "Aucune API déployée",
      failed: 0,
      hours: undefined,
    };
  }
  const state = found === "none" ? undefined : found;
  const look = healthOf({ data: state, isError });
  if (look.kind !== "up" || state?.state !== "up") {
    return {
      kind: look.kind,
      problem: look.kind === "problem" && state && state.state !== "up" ? state.state : undefined,
      text: look.text,
      failed: 0,
      hours: undefined,
    };
  }
  const failed = state.recent?.failed ?? state.runs.failed ?? 0;
  const hours = state.recent?.hours;
  const parts = [
    ...(failed > 0
      ? [
          hours === undefined
            ? `${formatCount(failed)} ${plural(failed, "échoué")}`
            : `${formatCount(failed)} ${plural(failed, "échoué")} en ${hours} h`,
        ]
      : []),
    ...COUNTED.filter(({ status }) => (state.runs[status] ?? 0) > 0).map(({ status, label }) =>
      label(state.runs[status] ?? 0),
    ),
  ];
  return {
    kind: "up",
    problem: undefined,
    text: parts.length > 0 ? parts.join(", ") : "Rien en cours, rien en échec",
    failed,
    hours,
  };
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
  // When the project was opened, which its card on the home page says: each page of it opens it.
  const opened = project?.id;
  useEffect(() => {
    if (opened) {
      setPreferences({
        opened: { ...getPreferences().opened, [opened]: new Date().toISOString() },
      });
    }
  }, [opened]);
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
