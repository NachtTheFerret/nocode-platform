import { useQueries } from "@tanstack/react-query";

import {
  getListEnvironmentWorkflowsQueryOptions,
  getReadEnvironmentHealthQueryOptions,
} from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { InlineCode } from "#src/components/ui/inline-code";
import { upOf } from "#src/lib/environment";
import { countOf } from "#src/lib/format";
import { type EnvironmentReading, type RunsLeft } from "#src/lib/retiring";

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

const names = new Intl.ListFormat("fr", { type: "conjunction" });

/** The runs a deletion leaves without the code of their version, in words. */
export function RunsLeftSaid({
  slug,
  version,
  left,
}: {
  slug: string;
  version: number;
  left: RunsLeft[];
}) {
  const alone = left.length === 1 && left[0]!.unfinished === 1;
  return (
    <>
      {names.format(left.map(({ name, unfinished }) => `${countOf(unfinished, "run")} de ${name}`))}{" "}
      {alone ? "utilise" : "utilisent"} encore la v{version} de <InlineCode>{slug}</InlineCode> :
      sans ce fichier, {alone ? "il sera bloqué" : "ils seront bloqués"}.
    </>
  );
}
