import { linkOptions, useParams } from "@tanstack/react-router";

// The places of the console, written once: each is both the props of a `<Link>` and what
// `navigate()` takes. A route renamed is renamed here.

export interface EnvironmentIds {
  projectId: string;
  environmentId: string;
}

export interface RunIds extends EnvironmentIds {
  runId: string;
}

export const homeLink = () => linkOptions({ to: "/" });

export const settingsLink = () => linkOptions({ to: "/settings" });

export const projectLink = (projectId: string) =>
  linkOptions({ to: "/projects/$projectId", params: { projectId } });

/** The overview of an environment. */
export const overviewLink = ({ projectId, environmentId }: EnvironmentIds) =>
  linkOptions({
    to: "/projects/$projectId/environments/$environmentId",
    params: { projectId, environmentId },
  });

/** The runs of an environment, filtered, or with a run open beside them. */
export const runsLink = (
  { projectId, environmentId }: EnvironmentIds,
  search: { workflow?: string; run?: string } = {},
) =>
  linkOptions({
    to: "/projects/$projectId/environments/$environmentId/runs",
    params: { projectId, environmentId },
    search,
  });

/** The page of a run, with one of its steps chosen. */
export const runLink = (
  { projectId, environmentId, runId }: RunIds,
  search: { step?: string } = {},
) =>
  linkOptions({
    to: "/projects/$projectId/environments/$environmentId/runs/$runId",
    params: { projectId, environmentId, runId },
    search,
  });

/** The environment of the page, from any route under it; undefined elsewhere. */
export function useEnvironmentParams(): EnvironmentIds | undefined {
  const { projectId, environmentId } = useParams({ strict: false }) as Partial<EnvironmentIds>;
  return projectId && environmentId ? { projectId, environmentId } : undefined;
}
