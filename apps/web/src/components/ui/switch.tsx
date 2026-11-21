import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import type { ComponentProps } from "react";

import { cn } from "#src/lib/utils";

/**
 * A setting on or off, its label around it or named by `aria-labelledby`. A form frozen while it
 * sends passes `disabled`: Base UI draws a `span`, which a disabled `<fieldset>` does not reach.
 */
export function Switch({
  className,
  ...props
}: Omit<ComponentProps<typeof SwitchPrimitive.Root>, "className" | "children"> & {
  className?: string;
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "hit-area inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border bg-muted transition-colors data-[checked]:bg-primary data-[disabled]:cursor-not-allowed data-[disabled]:opacity-60",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="block size-4 translate-x-0.5 rounded-full bg-background shadow transition-transform data-[checked]:translate-x-4" />
    </SwitchPrimitive.Root>
  );
}
