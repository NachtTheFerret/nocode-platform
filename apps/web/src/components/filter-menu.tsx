import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown, X } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

export interface FilterOption {
  value: string;
  label: string;
  icon?: ReactNode;
}

/**
 * A filter as a chip: its name, the value it keeps, a menu to change it and a cross to remove it.
 * Empty, it reads « tous ». A value its options do not hold (a link, a workflow that is gone) shows
 * as it is, never as « tous ».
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
  // The highlighted item has a ring too: its background is hardly lighter than the popup.
  const item =
    "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:inset-ring-1 data-highlighted:inset-ring-ring";
  return (
    <span
      className={cn(
        "inline-flex h-7 items-center rounded-md border text-sm",
        chosen ? "border-primary/50 bg-primary/10" : "bg-background",
      )}
    >
      <Menu.Root>
        <Menu.Trigger className="inline-flex h-full items-center gap-1.5 rounded-md px-2 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring">
          <span className="text-muted-foreground">{label}</span>
          <span className="inline-flex items-center gap-1 font-medium">
            {chosen?.icon}
            {chosen?.label ?? "tous"}
          </span>
          <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={6} align="start" className="z-50">
            <Menu.Popup className="max-h-80 min-w-48 overflow-y-auto rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-xl outline-none">
              <Menu.RadioGroup
                value={value ?? ""}
                onValueChange={(next: string) => onChange(next || undefined)}
              >
                {[{ value: "", label: "Tous" } as FilterOption, ...options].map((option) => (
                  <Menu.RadioItem
                    key={option.value}
                    value={option.value}
                    closeOnClick
                    className={item}
                  >
                    <span className="grid size-4 place-items-center">
                      <Menu.RadioItemIndicator>
                        <Check aria-hidden className="size-3.5" />
                      </Menu.RadioItemIndicator>
                    </span>
                    {option.icon}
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
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {chosen && (
        <button
          type="button"
          aria-label={`Retirer le filtre ${label}`}
          onClick={() => onChange(undefined)}
          className="grid h-full place-items-center rounded-r-md border-l px-1.5 text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      )}
    </span>
  );
}
