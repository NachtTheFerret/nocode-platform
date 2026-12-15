import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

/** A key, or a chord, as it is pressed: « Ctrl K », « ? », « Entrée ». */
export function Kbd({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex items-center rounded border bg-muted px-1 font-mono text-[0.7rem] leading-4 whitespace-nowrap",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
