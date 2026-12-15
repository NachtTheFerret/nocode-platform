import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

/** The look of code in a sentence: the documentation of a project draws its `code` the same. */
export const inlineCode = "rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]";

/**
 * Code in a sentence: a name of the code (`ADMIN_API_KEY`), a path or an address that leads
 * nowhere. Only a link looks like one; what is not one reads as code.
 */
export function InlineCode({ children, className }: { children?: ReactNode; className?: string }) {
  return <code className={cn(inlineCode, "[overflow-wrap:anywhere]", className)}>{children}</code>;
}
