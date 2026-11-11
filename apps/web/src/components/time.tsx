import { usePreferences } from "#src/lib/preferences";
import { duration } from "#src/lib/runs";
import { describe, useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/**
 * A date as the viewer chose to read it, relative or absolute; its full value, local and UTC to
 * the millisecond, in its tooltip and its `dateTime`.
 */
export function Time({ value, className }: { value: string | null; className?: string }) {
  const preferences = usePreferences();
  const now = useNow();
  if (value === null) {
    return <span className="text-muted-foreground">—</span>;
  }
  const { shown, title } = describe(value, preferences, now);
  return (
    <time dateTime={value} title={title} className={cn("whitespace-nowrap", className)}>
      {shown}
    </time>
  );
}

/**
 * The time between two dates; until now, on the clock of the page, for what is not finished: it
 * moves on with the relative dates, without a render of what holds it.
 */
export function Elapsed({ from, to }: { from: string | null; to: string | null }) {
  const now = useNow();
  return <>{duration(from, to, now)}</>;
}
