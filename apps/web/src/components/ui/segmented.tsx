import { pressable } from "#src/components/ui/toggle-chip";
import { cn } from "#src/lib/utils";

/**
 * A choice among a few, all in sight, on one line: each option a button that says whether it is
 * the one. The chosen one is lifted (a surface, a ring, a shadow) in a moment; no thumb slides
 * between them.
 */
export function Segmented<Value extends string | number | boolean>({
  label,
  value,
  options,
  onChange,
  size = "default",
  className,
  "aria-describedby": describedBy,
}: {
  label: string;
  value: Value;
  options: { value: Value; label: string }[];
  onChange: (value: Value) => void;
  /** `sm`: 28 px, as tall as the chips and the fields of a toolbar; its options 24 px. */
  size?: "default" | "sm";
  className?: string;
  /** What says more of the choice: the hint of a setting. */
  "aria-describedby"?: string | undefined;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      aria-describedby={describedBy}
      className={cn(
        "inline-flex max-w-full rounded-lg border bg-muted/40",
        size === "sm" ? "p-px text-xs" : "p-0.5 text-sm",
        className,
      )}
    >
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={cn(
            pressable,
            // A ring of its own (inset, not the one of the focus): white on a white card, the
            // chosen one read only by its colour.
            size === "sm" ? "px-2" : "px-2.5 py-1",
            "rounded-md whitespace-nowrap text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm aria-pressed:inset-ring-1 aria-pressed:inset-ring-input dark:aria-pressed:bg-accent",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
