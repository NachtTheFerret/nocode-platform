import { ArrowDown, ArrowUp } from "lucide-react";
import { useTranslation } from "react-i18next";

export type SortDirection = "ascending" | "descending";

/** What `aria-sort` says of a header: its direction when the list is sorted by it, else nothing. */
export function ariaSort(active: boolean, desc: boolean): SortDirection | undefined {
  return active ? (desc ? "descending" : "ascending") : undefined;
}

/**
 * The button of a header that sorts by its column, with an arrow for the way it sorts. The header
 * cell carries `aria-sort` (see `ariaSort`). It keeps its size in the header row: its target grows
 * around it instead (24 px with a mouse, 44 px on a touch screen).
 */
export function SortButton({
  label,
  direction,
  onClick,
  children = label,
}: {
  label: string;
  direction: SortDirection | undefined;
  onClick: () => void;
  /** What it shows, its label by default: a name with its places to break, say. */
  children?: React.ReactNode;
}) {
  const { t } = useTranslation(["shell", "common"]);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t("common:sortBy", { label })}
      className="hit-area inline-flex min-h-[24px] items-center gap-1 rounded-sm transition-colors duration-fast ease-move outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span>{children}</span>
      {direction === "descending" && <ArrowDown aria-hidden className="size-3" />}
      {direction === "ascending" && <ArrowUp aria-hidden className="size-3" />}
    </button>
  );
}
