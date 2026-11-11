import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

/**
 * What a button that says whether it is on shares with the others: the hover, the focus ring, a
 * short colour change, and its target, 24 px at least with a mouse and 44 px on a touch screen.
 * The focus ring shows at once: only colours fade.
 */
export const pressable =
  "outline-none transition-[color,background-color,border-color] duration-fast ease-move hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring min-h-[24px] pointer-coarse:min-h-11 pointer-coarse:min-w-11";

/** A facet to keep or not, which says whether it is kept: « Étape 12 », « Échoué 1 ». */
export function ToggleChip({
  pressed,
  onPressedChange,
  className,
  children,
}: {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
      className={cn(
        pressable,
        "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs text-muted-foreground aria-pressed:border-primary/50 aria-pressed:bg-primary/10 aria-pressed:text-foreground",
        className,
      )}
    >
      {children}
    </button>
  );
}
