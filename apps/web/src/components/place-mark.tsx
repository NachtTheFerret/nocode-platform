import type { PlaceColor, PlaceIcon } from "@repo/schemas";

import { PLACE_COLOR, PLACE_ICON } from "#src/lib/appearance";
import { cn } from "#src/lib/utils";

/**
 * The mark of a project: its icon, or the first letter of its name, on a tile of its colour. Drawn
 * beside its name, never instead of it.
 */
export function ProjectMark({
  project,
  className,
}: {
  project: { name: string; icon: PlaceIcon | null; color: PlaceColor | null };
  className?: string;
}) {
  const color = project.color ? PLACE_COLOR[project.color] : undefined;
  const Icon = project.icon ? PLACE_ICON[project.icon].icon : undefined;
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded text-[0.65rem] font-semibold uppercase [&_svg]:size-3.5!",
        color ? cn(color.tint, color.text) : "bg-sidebar-accent",
        className,
      )}
    >
      {Icon ? <Icon /> : project.name.slice(0, 1)}
    </span>
  );
}
