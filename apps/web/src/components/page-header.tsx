import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

export interface Crumb {
  label: ReactNode;
  /** A link, but the last crumb, which is the page. */
  link?: LinkProps;
}

/**
 * An environment named like a production one is marked as such on every page of it; not a
 * « Préproduction », a « preprod » or a « non-prod », which are named after it.
 */
export function isProduction(name: string) {
  const plain = name.normalize("NFD").replace(/\p{M}/gu, "");
  return /(?<!(?:pre|non)[\s_-]?)prod/i.test(plain);
}

/**
 * The bar at the top of a page: where it is, as links, and what acts on it. The environment of
 * the page shows its name; a production one stands out.
 */
export function PageHeader({
  crumbs,
  environment,
  actions,
}: {
  crumbs: Crumb[];
  environment?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-10 flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-background/90 px-4 py-1.5 backdrop-blur">
      <nav aria-label="Fil d'Ariane" className="min-w-0">
        <ol className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
          {crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1;
            return (
              <li key={index} className="flex min-w-0 items-center gap-1">
                {index > 0 && (
                  <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                {crumb.link && !last ? (
                  <Link
                    {...crumb.link}
                    className="truncate text-muted-foreground hover:text-foreground"
                  >
                    {crumb.label}
                  </Link>
                ) : (
                  <span
                    aria-current={last ? "page" : undefined}
                    className={cn("truncate", last && "font-medium")}
                  >
                    {crumb.label}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      {environment && (
        <span
          className={cn(
            "rounded border px-1.5 py-0.5 font-mono text-[0.7rem] font-medium tracking-wider uppercase",
            isProduction(environment)
              ? "border-status-failed/50 bg-status-failed/10 text-status-failed"
              : "border-status-completed/40 text-status-completed",
          )}
        >
          {environment}
        </span>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>
    </header>
  );
}
