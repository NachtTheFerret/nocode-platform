import { ChevronDown } from "lucide-react";
import type * as React from "react";

import { type FieldVariant, INLINE_FIELD } from "#src/components/ui/input";
import { cn } from "#src/lib/utils";

/**
 * A choice in a list of the system, drawn as the fields are: its height, its border, its focus,
 * its text on the same line as theirs, a chevron of the console in place of the arrow of the
 * browser. The list itself stays the browser's: on a phone, its wheel. `inline`, in a row of a
 * table, is only underlined at rest, as an inline Input, and is as wide as its value, so that its
 * chevron, which says it is a list, stays beside it.
 */
export function Select({
  className,
  wrapperClassName,
  variant = "default",
  children,
  ...props
}: React.ComponentProps<"select"> & { wrapperClassName?: string; variant?: FieldVariant }) {
  return (
    <span className={cn("relative inline-flex min-w-0", wrapperClassName)}>
      <select
        data-slot="select"
        data-variant={variant}
        className={cn(
          "h-8 w-full min-w-0 appearance-none truncate rounded-lg border border-input bg-transparent py-0 pr-8 pl-2.5 text-base leading-none transition-[color,background-color,border-color,box-shadow] duration-base outline-none hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/14 pointer-coarse:h-11",
          // The list the browser opens takes the colours of the console.
          "[&>option]:bg-popover [&>option]:text-popover-foreground",
          variant === "inline" && [INLINE_FIELD, "field-sizing-content w-auto pr-6 pl-1.5"],
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground",
          variant === "inline" && "right-1.5 size-3.5",
        )}
      />
    </span>
  );
}
