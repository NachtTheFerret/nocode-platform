import type { ReactNode } from "react";

/**
 * A polite live region, in the page before what it says: a screen reader does not read a region
 * created with its text. Put what it says in it as it comes. Empty, it is drawn out of the flow
 * (`sr-only`), so it adds no gap, not hidden: `display: none` would take it out of the
 * accessibility tree.
 */
export function Status({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="empty:sr-only">
      {children}
    </div>
  );
}
