import { type ReactNode, useLayoutEffect, useRef } from "react";

import { cn } from "#src/lib/utils";

/** A heading that had the focus was replaced: the next one to mount takes it. */
let focusPending = false;

/**
 * The `<h1>` of a page. After a navigation it takes the focus (the root layout gives it), which a
 * screen reader reads; when the page swaps its loading heading for that of its data, the focus
 * moves to the new one instead of falling to the document. On a touch screen, a line of it is as
 * tall as the controls of 44 px that some headings have beside them (the live mode of the runs,
 * the copy of a run id, the reset of the settings), which their row centres it on: alone or not,
 * every heading starts at one height from page to page.
 */
export function PageHeading({ children, className }: { children: ReactNode; className?: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const element = heading.current;
    if (focusPending) {
      focusPending = false;
      // Where the page is scrolled stays: the router may have restored it.
      element?.focus({ preventScroll: true });
    }
    return () => {
      if (element && document.activeElement === element) {
        focusPending = true;
      }
    };
  }, []);
  return (
    <h1 ref={heading} tabIndex={-1} className={cn("outline-none pointer-coarse:py-2", className)}>
      {children}
    </h1>
  );
}
