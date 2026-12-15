import { Check, Copy, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { IconButton } from "#src/components/ui/icon-button";
import { copyAndAnnounce } from "#src/lib/clipboard";
import { shortId } from "#src/lib/format";
import { FEEDBACK_MS } from "#src/lib/polling";
import { cn } from "#src/lib/utils";

/**
 * Copies `value`, and shows for a moment that it did, or that it could not: its icon turns into a
 * check, or a cross, and the one live region of the page says it.
 */
export function CopyButton({
  value,
  label,
  className,
}: {
  value: string;
  /** What is copied, for a screen reader: « Copier l'identifiant ». */
  label: string;
  className?: string;
}) {
  const { t } = useTranslation(["shell", "common"]);
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") {
      return;
    }
    const timer = setTimeout(() => setState("idle"), FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [state]);
  // The three icons are stacked and cross-fade: the swap never moves the toolbar around it.
  const swap = "size-3 transition-[opacity,scale] duration-fast motion-reduce:transition-opacity";
  return (
    <IconButton
      label={label}
      title={state === "failed" ? t("common:copy.failed") : label}
      data-state={state}
      className={cn("relative text-muted-foreground", className)}
      onClick={async (event) => {
        event.stopPropagation();
        setState((await copyAndAnnounce(value)) ? "copied" : "failed");
      }}
    >
      <Copy
        aria-hidden
        className={cn(
          swap,
          "ease-move group-data-[state=copied]/button:scale-50 group-data-[state=copied]/button:opacity-0 group-data-[state=failed]/button:scale-50 group-data-[state=failed]/button:opacity-0",
        )}
      />
      <Check
        aria-hidden
        className={cn(
          swap,
          "absolute scale-50 text-status-completed opacity-0 ease-enter group-data-[state=copied]/button:scale-100 group-data-[state=copied]/button:opacity-100",
        )}
      />
      <X
        aria-hidden
        className={cn(
          swap,
          "absolute scale-50 text-destructive opacity-0 ease-enter group-data-[state=failed]/button:scale-100 group-data-[state=failed]/button:opacity-100",
        )}
      />
    </IconButton>
  );
}

/** An id in mono, cut to its ends, whole in its tooltip, with its copy button. */
/**
 * A long value on one line (a key, an id): cut with « … » where it runs out of room, whole in its
 * tooltip and in what its button copies, which reads it on a touch screen too.
 */
export function LongValue({
  value,
  label,
  className,
}: {
  value: string;
  /** What is copied, for a screen reader: « Copier la clé d'idempotence ». */
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn("inline-flex max-w-full min-w-0 items-center gap-0.5 align-middle", className)}
    >
      <code title={value} className="min-w-0 truncate font-mono">
        {value}
      </code>
      <CopyButton value={value} label={label} className="shrink-0" />
    </span>
  );
}

export function ShortId({ id, label }: { id: string; label?: string }) {
  const { t } = useTranslation(["shell", "common"]);
  return (
    <span className="inline-flex items-center gap-0.5">
      <code title={id} className="font-mono text-xs text-muted-foreground">
        {shortId(id)}
      </code>
      <CopyButton value={id} label={label ?? t("common:copy.id")} />
    </span>
  );
}
