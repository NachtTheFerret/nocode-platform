import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { pressable } from "#src/components/ui/toggle-chip";
import { cn } from "#src/lib/utils";

/** Where the chosen option sits in its group, for the thumb under it. */
interface Thumb {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * A choice among a few, all in sight, on one line: each option a button that says whether it is
 * the one. A thumb under the chosen one slides to the next choice (at once when the viewer asks
 * for less motion); until it is measured, the chosen option carries its own surface. Forced
 * colours paint its surface as the page and drop its shadow: a border of the text's colour frames
 * it then, under the Highlight ring of the keyboard. It keeps the width of its options, even in a
 * column that stretches its children (docs/dev/interface.md): a caller that wants it wider says so.
 */
export function Segmented<Value extends string | number | boolean>({
  label,
  value,
  options,
  onChange,
  size = "default",
  fill = false,
  className,
  disabled = false,
  "aria-describedby": describedBy,
}: {
  label: string;
  value: Value;
  /** Each option, its icon before its name when it has one: the name stays what is read. */
  options: { value: Value; label: string; icon?: ReactNode }[];
  onChange: (value: Value) => void;
  /**
   * The default is 32 px, as tall as a field beside it, its options stretched to it; `sm`, 28 px,
   * as tall as the chips of a toolbar, its options 24 px.
   */
  size?: "default" | "sm";
  /**
   * The whole width of its panel, its options sharing it: the switch between two views of one
   * thing, as Form / Code (docs/dev/interface.md). Any other keeps the width of its options.
   */
  fill?: boolean;
  className?: string;
  /**
   * Shown, reached with the keyboard and said disabled, but no option is taken: `aria-disabled`,
   * not `disabled`, so that the focus stays where it is.
   */
  disabled?: boolean;
  /** What says more of the choice: the hint of a setting. */
  "aria-describedby"?: string | undefined;
}) {
  const group = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<Thumb>();
  // The first place of the thumb is drawn as it is: only a change of choice slides.
  const [sliding, setSliding] = useState(false);
  const chosen = options.findIndex((option) => option.value === value);
  const labels = options.map((option) => option.label).join("\n");

  useLayoutEffect(() => {
    const element = group.current;
    if (!element) {
      return;
    }
    const measure = () => {
      const button = element.querySelectorAll<HTMLElement>("[data-option]")[chosen];
      setThumb(
        button
          ? {
              left: button.offsetLeft,
              top: button.offsetTop,
              width: button.offsetWidth,
              height: button.offsetHeight,
            }
          : undefined,
      );
    };
    measure();
    // A font that loads, a text size that changes, a label that grows: the thumb follows.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [chosen, labels]);

  useLayoutEffect(() => {
    if (thumb && !sliding) {
      const frame = requestAnimationFrame(() => setSliding(true));
      return () => cancelAnimationFrame(frame);
    }
  }, [thumb, sliding]);

  return (
    <div
      ref={group}
      role="group"
      aria-label={label}
      aria-describedby={describedBy}
      className={cn(
        "relative isolate inline-flex max-w-full rounded-lg border bg-muted/40",
        fill ? "w-full" : "w-fit",
        size === "sm" ? "p-px text-xs" : "min-h-8 p-0.5 text-sm",
        disabled && "opacity-50",
        className,
      )}
    >
      {thumb && (
        <span
          aria-hidden
          data-slot="segmented-thumb"
          className={cn(
            "absolute top-0 left-0 -z-10 rounded-md bg-background shadow-sm inset-ring-1 inset-ring-input dark:bg-accent forced-colors:border-2",
            sliding &&
              "transition-[translate,width,height] duration-base ease-move motion-reduce:transition-none",
          )}
          style={{
            translate: `${thumb.left}px ${thumb.top}px`,
            width: thumb.width,
            height: thumb.height,
          }}
        />
      )}
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          data-option=""
          aria-pressed={option.value === value}
          aria-disabled={disabled || undefined}
          onClick={() => {
            if (!disabled) onChange(option.value);
          }}
          className={cn(
            pressable,
            size === "sm" ? "px-2" : "px-2.5",
            fill && "flex-1 justify-center",
            "inline-flex items-center gap-1.5 rounded-md whitespace-nowrap text-muted-foreground aria-pressed:text-foreground [&>svg]:size-3.5 [&>svg]:shrink-0",
            // Before the thumb is measured, the chosen one is lifted on its own: a ring of its own
            // (inset, not the one of the focus), white on a white card, read not only by its colour.
            !thumb &&
              "aria-pressed:bg-background aria-pressed:shadow-sm aria-pressed:inset-ring-1 aria-pressed:inset-ring-input dark:aria-pressed:bg-accent forced-colors:aria-pressed:border-2",
          )}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}
