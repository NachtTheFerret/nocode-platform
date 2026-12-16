import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

/**
 * Says, under the button of a dialog, that it waits for a whole name. It keeps its room once the
 * name is there: the dialog is centred, and the button moved under the pointer at the last letter
 * (test of 2026-12-16).
 */
export function TypeAllHint({ done, children }: { done: boolean; children: ReactNode }) {
  return <p className={cn("text-xs text-muted-foreground", done && "invisible")}>{children}</p>;
}
