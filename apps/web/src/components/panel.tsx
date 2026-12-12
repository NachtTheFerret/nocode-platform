import type { LucideIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";

import { Loading, type QueryLike, QueryState } from "#src/components/load-state";
import { cn } from "#src/lib/utils";

/**
 * A block of a page on a card, named by its heading: a screen reader lists it as a region of that
 * name. The heading can always take the focus by script: `LoadError` hands it the focus of a
 * « Réessayer » that the data of the block replaces, which would fall to the document otherwise.
 * What it holds is laid out by its width (`@container`), not by the screen's.
 */
export function Panel({
  title,
  icon: Icon,
  level = 2,
  className,
  children,
}: {
  title: string;
  /** Muted, as in every panel: the colours are for what the panel holds. */
  icon?: LucideIcon;
  /** 3 for a panel of a section that has its own heading. */
  level?: 2 | 3;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const Heading = level === 3 ? "h3" : "h2";
  return (
    // Clipped to its corners: a row that hovers at its bottom stays inside the rounded border.
    <section
      aria-labelledby={id}
      className={cn("@container min-w-0 overflow-hidden rounded-xl border bg-card", className)}
    >
      <Heading
        id={id}
        tabIndex={-1}
        className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-semibold outline-none"
      >
        {Icon && <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        {title}
      </Heading>
      {children}
    </section>
  );
}

/** How long a loading line stays invisible: `--motion-wait` (styles.css). */
const WAIT_MS = 250;

/**
 * The data of a panel, or why there is none (`QueryState`), the failure inside the padding of the
 * panel. While it loads, `ghost` (data of the shape of what will come: as many rows as the page
 * knows there will be) is drawn invisible under the loading line: the panel is as tall as it will
 * be, and nothing under it moves when the data comes. What takes the place of a loading line the
 * viewer saw fades in; a fast read, or data already there, shows at once.
 */
export function PanelQuery<T, E = unknown>({
  query,
  loading,
  ghost,
  children,
}: {
  query: QueryLike<T, E>;
  loading: ReactNode;
  ghost: T;
  children: (data: T) => ReactNode;
}) {
  const [seen, setSeen] = useState(false);
  const [wasPending, setWasPending] = useState(query.isPending);
  if (query.isPending !== wasPending) {
    setWasPending(query.isPending);
    // Another read from nothing, whose line is not seen yet; or a failure, which shows at once
    // (and so does the data of a retry).
    if (query.isPending || query.data === undefined) {
      setSeen(false);
    }
  }
  useEffect(() => {
    if (!query.isPending) {
      return;
    }
    const timer = setTimeout(() => setSeen(true), WAIT_MS);
    return () => clearTimeout(timer);
  }, [query.isPending]);

  if (query.isPending) {
    return (
      <div className="relative">
        <div className="absolute inset-x-4 top-3 text-sm">
          <Loading>{loading}</Loading>
        </div>
        <div aria-hidden inert className="invisible">
          {children(ghost)}
        </div>
      </div>
    );
  }
  return (
    <div className={cn(query.data === undefined && "p-4", seen && "animate-fade-in")}>
      <QueryState query={query}>{children}</QueryState>
    </div>
  );
}
