import { useQueries } from "@tanstack/react-query";
import { useTranslation, Trans } from "react-i18next";

import {
  getListEnvironmentWorkflowsQueryOptions,
  getReadEnvironmentHealthQueryOptions,
} from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { InlineCode } from "#src/components/ui/inline-code";
import { upOf } from "#src/lib/environment";
import { listOf } from "#src/lib/format";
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

/** The runs a change leaves without the code of their version, in words: its file, or the code. */
export function RunsLeftSaid({
  slug,
  version,
  left,
  without = "file",
}: {
  slug: string;
  version: number;
  left: RunsLeft[];
  without?: "file" | "code";
}) {
  const { t } = useTranslation("runs");
  const runs = left.reduce((sum, { unfinished }) => sum + unfinished, 0);
  return (
    <>
      <Trans
        t={t}
        i18nKey={without === "file" ? "left.said" : "left.saidCode"}
        count={runs}
        values={{
          runs: listOf(
            left.map(({ name, unfinished }) =>
              t("left.ofEnvironment", { count: unfinished, name }),
            ),
          ),
          version,
          slug,
        }}
        components={{ slug: <InlineCode /> }}
      />
    </>
  );
}
