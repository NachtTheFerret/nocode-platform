import { usePreference } from "#src/lib/preferences";
import { describe, duration, useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/**
 * A date as the viewer chose to read it, relative or absolute; its full value, local and UTC to
 * the millisecond, in its tooltip and its `dateTime`. On one line, unless `className` lets it wrap
 * (`whitespace-normal`: between the date and the hour, in a narrow fact). A date is past, whatever
 * the clock of the server says, unless it `mayBeAhead`: a wake-up, a lease.
 */
export function Time({
  value,
  className,
  mayBeAhead = false,
}: {
  value: string | null;
  className?: string;
  mayBeAhead?: boolean;
}) {
  // Only what a date reads by: a column resized or the live mode turned off draws no date again.
  const dates = usePreference((preferences) => preferences.dates);
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const now = useNow();
  if (value === null) {
    return <span className="text-muted-foreground">—</span>;
  }
  const { shown, title } = describe(value, { dates, timeZone }, now, { mayBeAhead });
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
