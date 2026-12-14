import { Link } from "@tanstack/react-router";
import { History } from "lucide-react";

import { useListEnvironmentWorkflows } from "#src/api/generated/api";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { textLink } from "#src/components/ui/text-link";
import { upOf } from "#src/lib/environment";
import { type EnvironmentPlace, versionsHelpLink } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { isFinal } from "#src/lib/runs";

/**
 * On the page of a run of an older version than its workflow's current one (ADR 0022): that it
 * keeps the code it started with. The current version is the database's, read with the other
 * pages of the environment; until it is, or when it is not older, nothing.
 */
export function OldVersion({
  place,
  run,
}: {
  place: EnvironmentPlace;
  run: { workflow: string; version: number; status: string };
}) {
  const health = useEnvironmentHealth(place);
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: { ...environmentQuery, enabled: upOf(health) !== undefined },
  });
  const current = workflows.data?.workflows.find(
    (workflow) => workflow.slug === run.workflow,
  )?.currentVersion;
  if (current === undefined || run.version >= current) return null;
  const keeps = isFinal(run.status) ? "a gardé" : "garde";
  return (
    <p className="flex items-start gap-2 text-sm text-muted-foreground">
      <History aria-hidden className="mt-[0.1em] size-[1.15em] shrink-0" />
      <span>
        v{run.version} · ancienne version : ce run {keeps} le code avec lequel il a démarré. La
        version courante est la v{current}.{" "}
        <Link {...versionsHelpLink()} className={textLink}>
          Comment marchent les versions
        </Link>
      </span>
    </p>
  );
}
