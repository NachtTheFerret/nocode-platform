import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "#src/components/ui/button";
import { copyText } from "#src/lib/clipboard";
import { cn } from "#src/lib/utils";

/** Copies `value`, says it did for a moment, and says it when it could not. */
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
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") {
      return;
    }
    const timer = setTimeout(() => setState("idle"), 1500);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={state === "failed" ? "La copie a échoué" : label}
      className={cn("text-muted-foreground", className)}
      onClick={async (event) => {
        event.stopPropagation();
        setState((await copyText(value)) ? "copied" : "failed");
      }}
    >
      {state === "copied" ? (
        <Check aria-hidden className="text-status-completed" />
      ) : (
        <Copy aria-hidden />
      )}
      <span role="status" className="sr-only">
        {state === "copied" ? "Copié" : state === "failed" ? "La copie a échoué" : ""}
      </span>
    </Button>
  );
}

/** An id in mono, cut to its ends, whole in its tooltip, with its copy button. */
export function ShortId({ id, label = "Copier l'identifiant" }: { id: string; label?: string }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      <code title={id} className="font-mono text-xs text-muted-foreground">
        {id.slice(0, 8)}…{id.slice(-4)}
      </code>
      <CopyButton value={id} label={label} />
    </span>
  );
}
