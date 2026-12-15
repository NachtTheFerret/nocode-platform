import { Link } from "@tanstack/react-router";
import { History } from "lucide-react";

import { textLink } from "#src/components/ui/text-link";
import { versionsHelpLink } from "#src/lib/links";
import { isFinal } from "#src/lib/runs";

/**
 * On the page of a run of an older version than its workflow's current one (ADR 0022): that it
 * keeps the code it started with. Until the current version is read, or when the run's is not
 * older, nothing.
 */
export function OldVersion({
  run,
  current,
}: {
  run: { version: number; status: string };
  /** The version new runs take, as `useRunVersion` read it. */
  current: number | undefined;
}) {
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
