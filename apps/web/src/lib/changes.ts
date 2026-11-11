import { useEffect, useState } from "react";

import { FEEDBACK_MS } from "#src/lib/polling";

// What a read changed in a list, marked for a moment: a run that came, a status that moved. Worked
// out during the render, as React keeps what an earlier render saw, never in an effect that would
// draw the list twice.

export type Change = "added" | "changed";

const NONE: ReadonlyMap<string, Change> = new Map();

/** More changes than this in one read are not news (a page turned, a list reset): none is marked. */
const MAX_MARKED = 10;

/**
 * The items of `items` that came or changed since the previous read of the same `scope`, by id,
 * for `holdMs`. Nothing on the first read of a scope, nor while `items` is undefined (a placeholder
 * while another list loads): another list is not a change of this one.
 */
export function useChanges<T>(
  items: readonly T[] | undefined,
  scope: string,
  idOf: (item: T) => string,
  signatureOf: (item: T) => unknown,
  holdMs = FEEDBACK_MS,
): ReadonlyMap<string, Change> {
  const [seen, setSeen] = useState<{ scope: string; items: readonly T[] }>();
  const [changes, setChanges] = useState(NONE);
  if (items !== undefined && items !== seen?.items) {
    setSeen({ scope, items });
    if (seen?.scope === scope) {
      const before = new Map(seen.items.map((item) => [idOf(item), signatureOf(item)]));
      const next = new Map<string, Change>();
      for (const item of items) {
        const id = idOf(item);
        if (!before.has(id)) {
          next.set(id, "added");
        } else if (before.get(id) !== signatureOf(item)) {
          next.set(id, "changed");
        }
      }
      if (next.size > 0) {
        setChanges(next.size <= MAX_MARKED ? next : NONE);
      }
    } else {
      setChanges(NONE);
    }
  }
  useEffect(() => {
    if (changes.size === 0) {
      return;
    }
    const timer = setTimeout(() => setChanges(NONE), holdMs);
    return () => clearTimeout(timer);
  }, [changes, holdMs]);
  return changes;
}

/** Whether `value` changed less than `holdMs` ago: never on the first render. */
export function useChanged(value: unknown, holdMs = FEEDBACK_MS) {
  const [seen, setSeen] = useState(value);
  // A new object each change, so that a change during the hold holds again.
  const [held, setHeld] = useState<object | null>(null);
  if (!Object.is(value, seen)) {
    setSeen(value);
    setHeld({});
  }
  useEffect(() => {
    if (held === null) {
      return;
    }
    const timer = setTimeout(() => setHeld(null), holdMs);
    return () => clearTimeout(timer);
  }, [held, holdMs]);
  return held !== null;
}
