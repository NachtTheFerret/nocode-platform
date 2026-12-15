import { ChevronDown } from "lucide-react";
import { type ComponentProps, type KeyboardEvent, useLayoutEffect, useRef } from "react";

import { type FieldVariant, INLINE_FIELD } from "#src/components/ui/input";
import { cn } from "#src/lib/utils";

/** Whether its list shows, in a browser that says it (`:open`): those that let the page draw it. */
function isOpen(select: HTMLSelectElement) {
  return CSS.supports("selector(select:open)") && select.matches(":open");
}

/**
 * The arrows on a closed list drawn by the page: the browser opens it, where its own list goes to
 * the next choice. The choice moves, as in the lists it draws itself; Space, Enter and Alt+Down
 * open it.
 */
function stepWithArrow(event: KeyboardEvent<HTMLSelectElement>) {
  const select = event.currentTarget;
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
  if (step === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.defaultPrevented || isOpen(select)) return;
  if (getComputedStyle(select).appearance !== "base-select") return;
  event.preventDefault();
  let next = select.selectedIndex + step;
  while (select.options[next]?.disabled) next += step;
  if (!select.options[next]) return;
  select.selectedIndex = next;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * A choice in a list of the system, drawn as the fields are: its height, its border, its focus,
 * its text on the same line as theirs, a chevron of the console in place of the arrow of the
 * browser. The list itself stays the browser's: on a phone, its wheel. `inline`, in a row of a
 * table, is only underlined at rest, as an inline Input, and is as wide as its value, so that its
 * chevron, which says it is a list, stays beside it.
 */
export function Select({
  className,
  wrapperClassName,
  variant = "default",
  children,
  onKeyDown,
  ref,
  ...props
}: ComponentProps<"select"> & { wrapperClassName?: string; variant?: FieldVariant }) {
  const own = useRef<HTMLSelectElement>(null);
  // Its choices, for styles.css: a list the console draws is else only as wide as its value.
  useLayoutEffect(() => {
    const select = own.current;
    if (select && variant === "default") {
      select.dataset.choices = Array.from(select.options, ({ text }) => text).join("\n");
    }
  });
  return (
    <span className={cn("relative inline-flex min-w-0", wrapperClassName)}>
      <select
        ref={(select) => {
          own.current = select;
          if (typeof ref === "function") return ref(select);
          if (ref) ref.current = select;
        }}
        data-slot="select"
        data-variant={variant}
        className={cn(
          "h-8 w-full min-w-0 appearance-none truncate rounded-lg border border-input bg-transparent py-0 pr-8 pl-2.5 text-base leading-none transition-[color,background-color,border-color,box-shadow] duration-base outline-none hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/14 pointer-coarse:h-11",
          // The list the browser opens takes the colours of the console.
          "[&>option]:bg-popover [&>option]:text-popover-foreground",
          variant === "inline" && [INLINE_FIELD, "field-sizing-content w-auto pr-6 pl-1.5"],
          className,
        )}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          // A list the console draws is in the page: its Escape closes it, and not the window too.
          if (event.key === "Escape" && isOpen(event.currentTarget)) event.stopPropagation();
          stepWithArrow(event);
        }}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground",
          variant === "inline" && "right-1.5 size-3.5",
        )}
      />
    </span>
  );
}
