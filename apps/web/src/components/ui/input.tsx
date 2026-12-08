import { Input as InputPrimitive } from "@base-ui/react/input";
import * as React from "react";

import { cn } from "#src/lib/utils";

/**
 * How a field is drawn: `inline` in a row of a table, whose column names it. At rest it is only
 * underlined, so that a table of them reads as its values, not as a grid of boxes, while each one
 * still shows it is a field, at the 3:1 of a field's border (WCAG 1.4.11). Square, as the cell it
 * is in. Its whole border comes back under the mouse, the ring with the focus, and the red one
 * while it is wrong.
 */
export type FieldVariant = "default" | "inline";

/** What `inline` changes, for Select too: tailwind-merge drops the classes it replaces. */
export const INLINE_FIELD =
  "rounded-none border-transparent border-b-input px-1.5 hover:border-input disabled:bg-transparent dark:bg-transparent dark:hover:bg-input/14 dark:disabled:bg-transparent";

function Input({
  className,
  type,
  variant = "default",
  ...props
}: React.ComponentProps<"input"> & { variant?: FieldVariant }) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      data-variant={variant}
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-[color,background-color,border-color,box-shadow] duration-base outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/14 dark:disabled:bg-input/38 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 pointer-coarse:h-11",
        variant === "inline" && INLINE_FIELD,
        className,
      )}
      {...props}
    />
  );
}

export { Input };
