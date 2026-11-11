import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown, X } from "lucide-react";
import type { ReactNode } from "react";

import { MenuPopup, menuItem } from "#src/components/ui/menu";
import { cn } from "#src/lib/utils";

export interface FilterOption {
  value: string;
  label: string;
  icon?: ReactNode;
}

/**
 * A filter as a chip: its name, the value it keeps, a menu to change it and a cross to remove it.
 * Empty, it reads « tous ». A value its options do not hold (a link, a workflow that is gone) shows
 * as it is, never as « tous ». On one line whatever its room: a long value is cut, whole in its
 * tooltip. Kept, it wears the tint of what is chosen, which reads as on, not as off.
 */
export function FilterMenu({
  label,
  value,
  options,
  onChange,
  state = "ready",
}: {
  label: string;
  value: string | undefined;
  options: FilterOption[];
  onChange: (value: string | undefined) => void;
  /** Whether the options are known yet, or could not be read. */
  state?: "ready" | "loading" | "error";
}) {
  const chosen =
    value === undefined
      ? undefined
      : (options.find((option) => option.value === value) ?? { value, label: value });
  // Options with icons each have a slot for one, « Tous » an empty one: their names in one column.
  const icons = options.some((option) => option.icon !== undefined);
  return (
    <span
      className={cn(
        // Chosen or not, by its colours, in a moment; the « × » that comes and its width, at once.
        "inline-flex h-7 max-w-full min-w-0 shrink-0 items-center rounded-md border text-sm whitespace-nowrap transition-colors pointer-coarse:h-auto",
        chosen ? "border-selected-border/60 bg-selected" : "border-input/50 bg-background",
      )}
    >
      <Menu.Root modal={false}>
        <Menu.Trigger className="inline-flex h-full min-w-0 items-center gap-1.5 rounded-md px-2 transition-colors outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted/60 pointer-coarse:min-h-11">
          <span className={chosen ? "text-foreground/70" : "text-muted-foreground"}>{label}</span>
          <span className="inline-flex min-w-0 items-center gap-1 font-medium">
            {chosen?.icon}
            <span title={chosen?.label} className="max-w-[14rem] truncate">
              {chosen?.label ?? "tous"}
            </span>
          </span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </Menu.Trigger>
        {/* As tall as its options, within the room the screen leaves under or over the chip (what
            Base UI measures for its positioner): it only scrolls on a screen too short for them. */}
        <MenuPopup className="max-h-(--available-height) min-w-48 overflow-y-auto overscroll-contain">
          <Menu.RadioGroup
            value={value ?? ""}
            onValueChange={(next: string) => onChange(next || undefined)}
          >
            {[{ value: "", label: "Tous" } as FilterOption, ...options].map((option) => (
              <Menu.RadioItem
                key={option.value}
                value={option.value}
                closeOnClick
                className={menuItem}
              >
                <span className="grid size-4 place-items-center">
                  <Menu.RadioItemIndicator>
                    <Check aria-hidden className="size-3.5" />
                  </Menu.RadioItemIndicator>
                </span>
                {icons && (
                  <span className="grid size-4 shrink-0 place-items-center">{option.icon}</span>
                )}
                <span className={cn(option.value === "" && "text-muted-foreground")}>
                  {option.label}
                </span>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
          {state !== "ready" && (
            <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
              {state === "loading" ? "Chargement…" : "La liste n'a pas pu se charger."}
            </p>
          )}
        </MenuPopup>
      </Menu.Root>
      {chosen && (
        <button
          type="button"
          aria-label={`Retirer le filtre ${label}`}
          onClick={() => onChange(undefined)}
          className="grid h-full min-w-[24px] place-items-center rounded-r-md border-l px-1.5 text-muted-foreground transition-colors outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      )}
    </span>
  );
}
