import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

/**
 * How wide a page is beside the sidebar: a column centred in it, `wide` for every page of the
 * console (the projects, a project, an environment, its runs, a run), `narrow` for a page of text
 * (the settings, a page not found, an error). A wide screen leaves room on each side of the
 * column, and from one page of the console to the next, nothing moves sideways.
 */
export type PageWidth = "wide" | "form" | "narrow";

/** The classes of each width, which the header and the body of a page share. */
export const pageColumn: Record<PageWidth, string> = {
  wide: "mx-auto w-full max-w-[100rem]",
  /** A guided page: a column of 720 px, its fields one under the other. */
  form: "mx-auto w-full max-w-[45rem]",
  narrow: "mx-auto w-full max-w-3xl",
};

/**
 * The body of every page, under its header: the same gutter on every page (16 px on a phone, 24 px
 * from a tablet), so that nothing moves between a page, its loading and its error. Its blocks are
 * stacked, 16 px apart, unless `className` makes it a grid (with `grid-cols-1` at its narrowest:
 * a bare grid grows to its widest item). Its layouts follow its width (`@container/page`), not
 * the screen's: the sidebar takes some of it. It is the column of its page (`width`), as its
 * header is: from `lg`, the crumbs start over its heading.
 */
export function PageBody({
  width = "wide",
  className,
  children,
}: {
  width?: PageWidth;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn("@container/page flex flex-col gap-4 p-4 md:p-6", pageColumn[width], className)}
    >
      {children}
    </div>
  );
}

/**
 * The title of the tab, the one way a page sets it: its parts, the most precise first, joined by
 * « · » (« Runs · Local »). A part not known yet is left out.
 */
export function PageTitle({ parts }: { parts: (string | null | undefined)[] }) {
  return <title>{parts.filter(Boolean).join(" · ")}</title>;
}
