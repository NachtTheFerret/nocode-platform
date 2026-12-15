import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown, X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { formatCount } from "#src/lib/format";
import { cn } from "#src/lib/utils";

export interface FacetOption {
  value: string;
  label: string;
  icon?: ReactNode;
  /** How many runs choosing it would give, when the project counts them (revision 3). */
  count?: number | undefined;
}

/**
 * A facet as a chip: its name, the values it keeps, a menu to tick several (or, `single`, to
 * choose one, as radio items), each with how many runs it would give, and a cross to remove it.
 * Empty, it reads « tous ». A value its options do not hold (a link, a workflow that is gone) shows
 * as it is, never as « tous ». On one line whatever its room: a long value is cut, whole in its
 * tooltip. Kept, it wears the tint of what is chosen, which reads as on, not as off.
 */
export function FacetMenu({
  label,
  values,
  options,
  onChange,
  single = false,
  empty,
  state = "ready",
}: {
  label: string;
  values: string[];
  options: readonly FacetOption[];
  onChange: (values: string[]) => void;
  /** One value at a time: a project before revision 3 filters by one. */
  single?: boolean;
  /** What it says with nothing chosen. */
  empty?: string;
  /** Whether the options are known yet, or could not be read. */
  state?: "ready" | "loading" | "error";
}) {
  const { t } = useTranslation("common");
  const chosen = values.map(
    (value) => options.find((option) => option.value === value) ?? { value, label: value },
  );
  // Options with icons each have a slot for one, « Tous » an empty one: their names in one column.
  const icons = options.some((option) => option.icon !== undefined);
  const said =
    chosen.length === 0
      ? (empty ?? t("facet.all"))
      : chosen.length <= 2
        ? chosen.map((option) => option.label).join(", ")
        : t("facet.chosen", { count: chosen.length });
  const toggle = (value: string, on: boolean) =>
    onChange(on ? [...values, value] : values.filter((candidate) => candidate !== value));
  /** What an item shows after its mark: its icon, its name, how many runs it gives. */
  const body = (option: FacetOption) => (
    <>
      {icons && <span className="grid size-4 shrink-0 place-items-center">{option.icon}</span>}
      <span className={cn("min-w-0 truncate", option.value === "" && "text-muted-foreground")}>
        {option.label}
      </span>
      {option.count !== undefined && (
        <span className="ml-auto pl-4 font-mono text-xs text-muted-foreground tabular-nums">
          {formatCount(option.count)}
        </span>
      )}
    </>
  );
  const all: FacetOption = { value: "", label: t("facet.allOption") };
  return (
    <span
      className={cn(
        // Chosen or not, by its colours, in a moment; the « × » that comes and its width, at once.
        "inline-flex h-7 max-w-full min-w-0 shrink-0 items-center rounded-md border text-sm whitespace-nowrap transition-colors pointer-coarse:h-auto",
        chosen.length > 0
          ? "border-selected-border/60 bg-selected"
          : "border-input/50 bg-background",
      )}
    >
      <MenuRoot>
        <Menu.Trigger className="inline-flex h-full min-w-0 items-center gap-1.5 rounded-md px-2 transition-colors outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted/60 pointer-coarse:min-h-11">
          <span className={chosen.length > 0 ? "text-foreground/70" : "text-muted-foreground"}>
            {label}
          </span>
          <span className="inline-flex min-w-0 items-center gap-1 font-medium">
            {chosen.length === 1 && chosen[0]!.icon}
            <span
              title={chosen.map((option) => option.label).join(", ") || undefined}
              className="max-w-[14rem] truncate"
            >
              {said}
            </span>
          </span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </Menu.Trigger>
        {/* As tall as its options, within the room the screen leaves under or over the chip (what
            Base UI measures for its positioner): it only scrolls on a screen too short for them. */}
        <MenuPopup className="max-h-(--available-height) min-w-52 overflow-y-auto overscroll-contain">
          {single ? (
            <Menu.RadioGroup
              value={values[0] ?? ""}
              onValueChange={(next: string) => onChange(next ? [next] : [])}
            >
              {[all, ...options].map((option) => (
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
                  {body(option)}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          ) : (
            <>
              <Menu.Item closeOnClick className={menuItem} onClick={() => onChange([])}>
                <span className="grid size-4 place-items-center">
                  {values.length === 0 && <Check aria-hidden className="size-3.5" />}
                </span>
                {body(all)}
              </Menu.Item>
              {options.map((option) => (
                <Menu.CheckboxItem
                  key={option.value}
                  checked={values.includes(option.value)}
                  onCheckedChange={(on) => toggle(option.value, on)}
                  className={menuItem}
                >
                  <span className="grid size-4 place-items-center">
                    <Menu.CheckboxItemIndicator>
                      <Check aria-hidden className="size-3.5" />
                    </Menu.CheckboxItemIndicator>
                  </span>
                  {body(option)}
                </Menu.CheckboxItem>
              ))}
            </>
          )}
          {state !== "ready" && (
            <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
              {state === "loading" ? t("loading.default") : t("facet.failed")}
            </p>
          )}
        </MenuPopup>
      </MenuRoot>
      {chosen.length > 0 && (
        <button
          type="button"
          aria-label={t("facet.remove", { label })}
          onClick={() => onChange([])}
          className="grid h-full min-w-[24px] place-items-center rounded-r-md border-l px-1.5 text-muted-foreground transition-colors outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      )}
    </span>
  );
}
