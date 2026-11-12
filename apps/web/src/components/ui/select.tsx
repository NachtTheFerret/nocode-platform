import { ChevronDown } from "lucide-react";
import type * as React from "react";

import { cn } from "#src/lib/utils";

/**
 * A choice in a list of the system, drawn as the fields are: its height, its border, its focus,
 * its text on the same line as theirs, a chevron of the console in place of the arrow of the
 * browser. The list itself stays the browser's: on a phone, its wheel.
 */
export function Select({
  className,
  wrapperClassName,
  children,
  ...props
}: React.ComponentProps<"select"> & { wrapperClassName?: string }) {
  return (
    <span className={cn("relative inline-flex min-w-0", wrapperClassName)}>
      <select
        data-slot="select"
        className={cn(
          "h-8 w-full min-w-0 appearance-none truncate rounded-lg border border-input bg-transparent py-0 pr-8 pl-2.5 text-base leading-none transition-[color,background-color,border-color,box-shadow] duration-base outline-none hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/14 pointer-coarse:h-11",
          // The list the browser opens takes the colours of the console.
          "[&>option]:bg-popover [&>option]:text-popover-foreground",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </span>
  );
}
