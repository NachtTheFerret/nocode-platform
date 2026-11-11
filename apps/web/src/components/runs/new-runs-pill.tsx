import { ArrowUp } from "lucide-react";

import { formatCount } from "#src/lib/format";

/**
 * Live, the runs that came since the list was shown wait behind this pill, which shows them. Its
 * live region is always there, so that a screen reader says the pill as it comes. It takes no
 * height (it would push the rows away under the pointer): it lies over the top of the list, and
 * sticks under the header while the list scrolls. Opaque, as it covers the column headers.
 */
export function NewRunsPill({ count, onShow }: { count: number; onShow: () => void }) {
  return (
    <div
      role="status"
      className="pointer-events-none sticky top-[calc(var(--header-h)+0.5rem)] z-10 flex h-0 justify-center"
    >
      {count > 0 && (
        <button
          type="button"
          onClick={onShow}
          className="pointer-events-auto mt-1 flex h-7 animate-drop items-center gap-1.5 rounded-full border border-primary/40 bg-popover px-3 text-sm text-primary shadow-md transition-colors outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11"
        >
          <ArrowUp aria-hidden className="size-3.5" />
          {count > 1
            ? `${formatCount(count)} nouveaux runs : les afficher`
            : "1 nouveau run : l'afficher"}
        </button>
      )}
    </div>
  );
}
