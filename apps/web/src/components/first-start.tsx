import { Check, Circle, LoaderCircle, X } from "lucide-react";
import { useId } from "react";

import { cn } from "#src/lib/utils";

export type StepState = "waiting" | "running" | "done" | "failed";

const STATE_WORD: Record<StepState, string> = {
  waiting: "À venir",
  running: "En cours",
  done: "Terminé",
  failed: "Échec",
};

/**
 * What the creation did and does, request by request: the project, then its repository. The
 * install of the dependencies and the first read of the code come after, in the background.
 */
export function FirstStart({
  name,
  steps,
}: {
  name: string;
  steps: { label: string; state: StepState }[];
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <div className="flex flex-col gap-0.5">
        <h2 id={`${id}-title`} className="text-base font-semibold">
          Premier démarrage
        </h2>
        <p className="text-sm text-muted-foreground">Création du projet {name}</p>
      </div>
      <ol className="flex flex-col gap-2">
        {steps.map(({ label, state }) => (
          <li
            key={label}
            className={cn(
              "flex items-center gap-2 text-sm",
              state === "waiting" && "text-muted-foreground",
            )}
          >
            {state === "done" ? (
              <Check aria-hidden className="text-status-success size-4 shrink-0" />
            ) : state === "running" ? (
              <LoaderCircle
                aria-hidden
                className="size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none"
              />
            ) : state === "failed" ? (
              <X aria-hidden className="size-4 shrink-0 text-destructive" />
            ) : (
              <Circle aria-hidden className="size-4 shrink-0" />
            )}
            <span>
              {STATE_WORD[state]} : {label}
            </span>
          </li>
        ))}
      </ol>
      <p className="text-sm text-muted-foreground">Le projet s'ouvrira dans l'éditeur à la fin.</p>
    </section>
  );
}
