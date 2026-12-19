import { APP_KINDS } from "@repo/schemas";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import {
  getListProjectsQueryKey,
  getReadApplicationsQueryKey,
  useReadApplications,
} from "#src/api/generated/api";
import type {
  ApplicationsRead,
  Environment,
  ProjectApplicationsItem,
} from "#src/api/generated/api.schemas";
import { i18n } from "#src/i18n/i18n";

/** How long a read of the folders `apps/*` stands before a page reads them again. */
const READ_AGAIN_MS = 30_000;

/**
 * The applications of a project, read again in the folders `apps/*` of its default branch and of
 * Dev's (ADR 0020) when a page of the project opens, then at most every 30 s as the window comes
 * back: a folder pushed meanwhile shows up by itself. A read that changed them has the list of the
 * projects, which every page reads them from, read again.
 */
export function useApplicationsRead(projectId: string | undefined) {
  const queryClient = useQueryClient();
  const read = useReadApplications(projectId ?? "", {
    query: { enabled: projectId !== undefined, retry: false, staleTime: READ_AGAIN_MS },
  });
  const changed = read.data?.changed === true;
  useEffect(() => {
    if (changed) void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
  }, [changed, read.dataUpdatedAt, queryClient]);
  return read;
}

/**
 * Reads them again at once after a commit or a merge, which may have brought one: Dev then runs it
 * without waiting for the next read (test of 2026-12-16, N3).
 */
export const readApplicationsAgain = (queryClient: QueryClient, projectId: string) =>
  queryClient.invalidateQueries({ queryKey: getReadApplicationsQueryKey(projectId) });

/**
 * Why an application has no address in an environment whose addresses the tool gives, Dev: there is
 * none to add by hand. Undefined in the others. Its code may be on no branch yet, or on the default
 * one alone: not brought to the branch of Dev, or deleted there.
 */
export function awaitsTheTool(
  environment: Pick<Environment, "deployedByTool" | "name"> | undefined,
  { type }: Pick<ProjectApplicationsItem, "type">,
) {
  if (!environment?.deployedByTool) return undefined;
  return i18n.t(`common:application.byTool.${type}`, { environment: environment.name });
}

/**
 * The name of the framework of an application, as its code says it (« NestJS », « FastAPI »,
 * « Vite »): undefined until a read found its folder, or for a kind this console does not know.
 */
export function frameworkOf(read: ApplicationsRead | undefined, applicationId: string) {
  const kind = read?.kinds[applicationId];
  return APP_KINDS.find((candidate) => candidate.id === kind)?.label;
}
