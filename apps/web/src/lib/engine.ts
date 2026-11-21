// What the console says of the engine of an environment, the same way on its dashboard and on the
// page of its database.

/** An outbox whose oldest emission waited longer than this is late: the dispatcher lags. */
export const OUTBOX_LATE_MS = 30_000;

/** The outbox of an engine, as its admin API and the health of its environment give it. */
interface Outbox {
  pending: number;
  oldest: string | null;
}

/**
 * Whether the outbox is late at `now`: emissions wait, the oldest for longer than
 * `OUTBOX_LATE_MS`. An environment that does not tell its outbox (`null`) is not.
 */
export function isOutboxLate<T extends Outbox>(
  outbox: T | null | undefined,
  now: number,
): outbox is T & { oldest: string } {
  return (
    outbox !== null &&
    outbox !== undefined &&
    outbox.pending > 0 &&
    outbox.oldest !== null &&
    now - Date.parse(outbox.oldest) > OUTBOX_LATE_MS
  );
}
