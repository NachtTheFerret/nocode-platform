import { linkOptions, useParams } from "@tanstack/react-router";

import type { AdminRunStatus } from "#src/api/generated/api.schemas";

// The places of the console, written once: each is both the props of a `<Link>` and what
// `navigate()` takes. A route renamed is renamed here.

/**
 * Where a page is: the identifiers of its project and its environment, in its address, and their
 * ids, which the API takes.
 */
export interface EnvironmentPlace {
  project: string;
  environment: string;
  projectId: string;
  environmentId: string;
}

/** What an address names: the identifiers alone. */
export type EnvironmentSlugs = Pick<EnvironmentPlace, "project" | "environment">;

/** The place of an environment of a project, as the list of the projects gives them. */
export function placeOf(
  project: { id: string; slug: string },
  environment: { id: string; slug: string },
): EnvironmentPlace {
  return {
    project: project.slug,
    environment: environment.slug,
    projectId: project.id,
    environmentId: environment.id,
  };
}

export const homeLink = () => linkOptions({ to: "/" });

export const settingsLink = () => linkOptions({ to: "/settings" });

/** The help page on the versions of a workflow (ADR 0022). */
export const versionsHelpLink = () => linkOptions({ to: "/help/versions" });

/** The guided page of a new project. */
export const newProjectLink = () => linkOptions({ to: "/projects/new" });

export const projectLink = (project: string) =>
  linkOptions({ to: "/projects/$project", params: { project } });

/** The merge requests of a project (ADR 0029). */
export const mergeRequestsLink = (project: string) =>
  linkOptions({ to: "/projects/$project/merge-requests", params: { project } });

/** A merge request of a project, at a tab of what it brings. */
export const mergeRequestLink = (
  project: string,
  number: number,
  search: { tab?: "commits" | "files" | "migrations" | "checks" } = {},
) =>
  linkOptions({
    to: "/projects/$project/merge-requests/$number",
    params: { project, number: String(number) },
    search,
  });

/** How an environment is doing: its applications, its runs of the last 24 hours. */
export const monitoringLink = ({ project, environment }: EnvironmentSlugs) =>
  linkOptions({
    to: "/projects/$project/environments/$environment/monitoring",
    params: { project, environment },
  });

/**
 * The editor of a project: the files of a branch, and the one open; or the file of a workflow, by
 * its slug, or of a table, by its name and at a column of it, as the index of the branch finds it.
 */
export const projectEditorLink = (
  project: string,
  search: {
    branch?: string;
    path?: string;
    test?: boolean;
    workflow?: string;
    table?: string;
    tableColumn?: string;
    /** Where the caret goes in the file opened, from 1. */
    line?: number;
    /** The latest migration of the branch, open under its badge: the question it waits for. */
    migration?: boolean;
  } = {},
) => linkOptions({ to: "/projects/$project/editor", params: { project }, search });

/**
 * The settings of a project, at its general tab: at its applications there, or at its repository
 * tab.
 */
export const projectSettingsLink = (project: string, part?: "applications" | "repository") =>
  linkOptions({
    to: "/projects/$project/settings",
    params: { project },
    search: part === "repository" ? { tab: "repository" as const } : {},
    hash: part === "applications" ? "applications" : undefined,
  });

/** The settings of an environment: its name, its look, its branch, its deployments. */
export const environmentSettingsLink = ({ project, environment }: EnvironmentSlugs) =>
  linkOptions({
    to: "/projects/$project/environments/$environment/settings",
    params: { project, environment },
  });

/** The overview of an environment. */
export const overviewLink = ({ project, environment }: EnvironmentSlugs) =>
  linkOptions({
    to: "/projects/$project/environments/$environment",
    params: { project, environment },
  });

/** An application in an environment: how it answers, what its workflows did. */
export const applicationLink = ({ project, environment }: EnvironmentSlugs, app: string) =>
  linkOptions({
    to: "/projects/$project/environments/$environment/apps/$app",
    params: { project, environment, app },
  });

/**
 * The database of an environment, on one of its tabs: its rows (Données, by default), its MCD, or
 * its engine with its clock and the APIs that read it.
 */
export const databaseLink = ({ project, environment }: EnvironmentSlugs, tab?: "mcd" | "engine") =>
  linkOptions({
    to: "/projects/$project/environments/$environment/database",
    params: { project, environment },
    search: tab === undefined ? {} : { tab },
  });

/** The Flux of an environment, a workflow chosen in it, or its chains filtered. */
export const fluxLink = (
  { project, environment }: EnvironmentSlugs,
  search: { sel?: string; q?: string; app?: string } = {},
) =>
  linkOptions({
    to: "/projects/$project/environments/$environment/flux",
    params: { project, environment },
    search,
  });

/** The workflows of an environment, filtered. */
export const workflowsLink = (
  { project, environment }: EnvironmentSlugs,
  search: { show?: "failing" | "late" | "disabled"; app?: string } = {},
) =>
  linkOptions({
    to: "/projects/$project/environments/$environment/workflows",
    params: { project, environment },
    search,
  });

/** The events of an environment: what emits each, what it starts, what waits for it. */
export const eventsLink = ({ project, environment }: EnvironmentSlugs) =>
  linkOptions({
    to: "/projects/$project/environments/$environment/events",
    params: { project, environment },
  });

/** A workflow of an environment, by its slug: what it does, what it did, its versions. */
export const workflowLink = ({ project, environment }: EnvironmentSlugs, workflow: string) =>
  linkOptions({
    to: "/projects/$project/environments/$environment/workflows/$workflow",
    params: { project, environment, workflow },
  });

/**
 * The runs of an environment, filtered, or with a run open beside them. Several statuses, or a
 * span back from now (`24h`), are read by revision 3 of the admin API only.
 */
export const runsLink = (
  { project, environment }: EnvironmentSlugs,
  {
    status,
    ...search
  }: {
    workflow?: string;
    run?: string;
    status?: AdminRunStatus | readonly AdminRunStatus[];
    since?: string;
    /** The key of a step the runs went through. */
    step?: string;
    /** Words of their error. */
    error?: string;
  } = {},
) =>
  linkOptions({
    to: "/projects/$project/environments/$environment/runs",
    params: { project, environment },
    search: {
      ...search,
      ...(status === undefined
        ? {}
        : { status: typeof status === "string" ? status : status.join(",") }),
    },
  });

/** The page of a run, with one of its steps chosen. */
export const runLink = (
  { project, environment, runId }: EnvironmentSlugs & { runId: string },
  search: { step?: string } = {},
) =>
  linkOptions({
    to: "/projects/$project/environments/$environment/runs/$runId",
    params: { project, environment, runId },
    search,
  });

/** The identifiers of the environment of the page, from any route under it; undefined elsewhere. */
export function useEnvironmentSlugs(): EnvironmentSlugs | undefined {
  const { project, environment } = useParams({ strict: false }) as Partial<EnvironmentSlugs>;
  return project && environment ? { project, environment } : undefined;
}

/**
 * An id where an identifier is expected: a link of before identifiers, or an id pasted. A uuidv7
 * starts with a digit, which an identifier never does.
 */
export const isId = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
