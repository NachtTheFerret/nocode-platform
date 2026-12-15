import { Info, TriangleAlert } from "lucide-react";

import { TONE_SURFACE } from "#src/components/status";
import { usePreference } from "#src/lib/preferences";
import { diagnosis } from "#src/lib/runs";
import { useEngineNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** Why a run that is not finished is where it is, in a sentence: on its page and in the pane. */
export function Diagnosis({
  run,
  absentIn,
  className,
}: {
  run: Parameters<typeof diagnosis>[0];
  /** The environment whose code has lost the version of the run, by its name (`useRunVersion`). */
  absentIn?: string | undefined;
  className?: string;
}) {
  // The clock of Postgres when the run was read: the delays of the engine follow it.
  const now = useEngineNow(run.now);
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const found = diagnosis(run, now, timeZone, absentIn);
  if (!found) {
    return null;
  }
  const Icon = found.tone === "danger" || found.tone === "warning" ? TriangleAlert : Info;
  return (
    <p
      className={cn(
        "flex items-start gap-2 rounded-lg px-3 py-2 text-sm",
        TONE_SURFACE[found.tone],
        className,
      )}
    >
      <Icon aria-hidden className="mt-[0.1em] size-[1.15em] shrink-0" />
      {/* An address or a key in the message may be longer than a phone is wide. */}
      <span className="min-w-0 wrap-anywhere">{found.text}</span>
    </p>
  );
}
