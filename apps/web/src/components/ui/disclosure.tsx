import { ChevronRight } from "lucide-react";
import { type ComponentProps } from "react";

import { cn } from "#src/lib/utils";

/**
 * What opens a `<details>`, with the chevron of the console in place of the triangle of the
 * browser. Its `<details>` has the class `group`, which turns the chevron as it opens.
 */
export function Summary({ className, children, ...props }: ComponentProps<"summary">) {
  return (
    <summary
      data-slot="summary"
      className={cn(
        "flex list-none items-start gap-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden",
        className,
      )}
      {...props}
    >
      {/* As tall as a line of the text beside it, to stay on its first line. */}
      <span aria-hidden className="flex h-lh shrink-0 items-center">
        <ChevronRight className="size-4 text-muted-foreground transition-transform duration-fast group-open:rotate-90" />
      </span>
      {children}
    </summary>
  );
}
