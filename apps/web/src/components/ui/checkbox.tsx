import { Check, Minus } from "lucide-react";
import { type ComponentProps, useEffect, useRef } from "react";

import { cn } from "#src/lib/utils";

/**
 * A box to check, drawn as the fields are: their border at 3:1 (WCAG 1.4.11), their hover, their
 * ring. Checked, or `indeterminate` when only some of what it stands for is, it is filled with the
 * primary colour. It stays an input of the browser: its label, the keyboard and a disabled
 * `<fieldset>` work as on any other. Forced colours give it back the browser's own drawing.
 */
export function Checkbox({
  className,
  indeterminate = false,
  ...props
}: Omit<ComponentProps<"input">, "type" | "ref" | "size"> & { indeterminate?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  // Only a property, which React does not know. A click clears it: it is set again at each render.
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate;
  });
  const mark =
    "pointer-events-none absolute inset-0 m-auto size-3/4 stroke-3 text-primary-foreground opacity-0 forced-colors:hidden";
  return (
    <span className={cn("relative inline-flex size-4 shrink-0 pointer-coarse:size-5", className)}>
      <input
        ref={input}
        type="checkbox"
        data-slot="checkbox"
        className="peer size-full cursor-pointer appearance-none rounded-[0.25rem] border border-input bg-transparent transition-[background-color,border-color,box-shadow] duration-base outline-none checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary hover:not-checked:not-indeterminate:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive dark:not-checked:not-indeterminate:bg-input/14 forced-colors:appearance-auto"
        {...props}
      />
      <Check
        aria-hidden
        className={cn(mark, "peer-checked:opacity-100 peer-indeterminate:opacity-0")}
      />
      <Minus aria-hidden className={cn(mark, "peer-indeterminate:opacity-100")} />
    </span>
  );
}
