import { useQueries } from "@tanstack/react-query";

import {
  getListEnvironmentWorkflowsQueryOptions,
  getReadEnvironmentHealthQueryOptions,
} from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { upOf } from "#src/lib/environment";
import type { EnvironmentReading } from "#src/lib/retiring";

/**
 * Every environment of a project read for its unfinished runs by version (ADR 0022): its check,
 * then its workflows once it is up. Nothing is read while it is not `enabled`.
 */
export function useEnvironmentReadings(
  projectId: string,
  environments: Project["environments"],
  enabled: boolean,
): EnvironmentReading[] {
  const healths = useQueries({
    queries: environments.map((environment) =>
      getReadEnvironmentHealthQueryOptions(projectId, environment.id, {
        query: { enabled, retry: false, staleTime: 30_000 },
      }),
    ),
  });
  const workflows = useQueries({
    queries: environments.map((environment, at) =>
      getListEnvironmentWorkflowsQueryOptions(projectId, environment.id, {
        query: {
          enabled: enabled && upOf(healths[at]!) !== undefined,
          retry: false,
          staleTime: 30_000,
        },
      }),
    ),
  });
  return environments.map((environment, at) => ({
    name: environment.name,
    health: healths[at]!,
    workflows: workflows[at]!,
  }));
}
