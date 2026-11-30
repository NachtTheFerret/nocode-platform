import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import type { ComponentProps } from "react";

import { cn } from "#src/lib/utils";

/**
 * A setting on or off, its label around it or named by `aria-labelledby`. A form frozen while it
 * sends passes `disabled`: Base UI draws a `span`, which a disabled `<fieldset>` does not reach.
 * Off, its track has the colour of the borders of the fields: 3:1 against the page and the cards,
 * in both themes (WCAG 1.4.11), the thumb clear on it. The keyboard on it draws an opaque ring, at
 * 3:1 on them too. Forced colours paint every background as the page: the thumb then takes the
 * colour of the text, and a switch on its track in Highlight, the thumb in HighlightText; the
 * outline that shows the keyboard there (styles.css) goes outside the track. Its thumb slides, at
 * once when the viewer asks for less motion.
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
        "hit-area inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border bg-input transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring data-[checked]:bg-primary data-[disabled]:cursor-not-allowed data-[disabled]:opacity-60 forced-colors:data-[checked]:bg-[Highlight]",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="block size-4 translate-x-0.5 rounded-full bg-background shadow transition-transform data-[checked]:translate-x-4 motion-reduce:transition-none forced-colors:bg-[CanvasText] forced-colors:data-[checked]:bg-[HighlightText]" />
    </SwitchPrimitive.Root>
  );
}
