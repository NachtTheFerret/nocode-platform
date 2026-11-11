import { CircleX } from "lucide-react";
import { useState } from "react";

import type { AdminRun } from "#src/api/generated/api.schemas";
import { CodeView } from "#src/components/code-view";
import { ErrorPanel } from "#src/components/error-panel";
import { PLACEHOLDER } from "#src/components/run/step-detail";
import { Button } from "#src/components/ui/button";
import { Segmented } from "#src/components/ui/segmented";
import { cn } from "#src/lib/utils";

/** The name and the message of an error, when it has them: what tells two errors apart. */
function signatureOf(error: unknown) {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  const { name, message } = error as { name?: unknown; message?: unknown };
  return typeof message === "string" ? `${String(name)}: ${message}` : null;
}

/**
 * What the run received, gave and how it failed, and the whole answer of the API. `shown`: the
 * step whose detail the page shows; when the run failed on its very error, the error is not drawn
 * a second time under it.
 */
export function RunValues({ run, shown }: { run: AdminRun; shown: string | undefined }) {
  const [view, setView] = useState<"values" | "raw">("values");
  const [again, setAgain] = useState(false);
  const file = run.id.slice(0, 8);
  const failed = run.steps.find((step) => step.key === shown && step.status === "failed");
  const signature = signatureOf(run.error);
  // The failed step shown, when the run failed on its error.
  const repeated =
    !again && failed !== undefined && signature !== null && signature === signatureOf(failed.error)
      ? failed
      : undefined;
  const error = run.error !== null && repeated === undefined;
  // Two columns only for two blocks: the input alone takes the width, not half of it.
  const pair = run.output !== null || error;
  return (
    <section aria-labelledby="values" className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id="values" className="text-sm font-semibold">
          Valeurs du run
        </h2>
        <Segmented
          size="sm"
          className="max-md:w-full max-md:[&>button]:flex-1"
          label="Vue des valeurs"
          value={view}
          onChange={setView}
          options={[
            { value: "values", label: "Entrée, sortie, erreur" },
            { value: "raw", label: "Réponse brute de l'API" },
          ]}
        />
      </div>
      {view === "raw" ? (
        <CodeView value={run} title="GET /admin/v1/runs/:id" filename={`run-${file}`} />
      ) : (
        <>
          {/* `items-start`: a block is as tall as its value, not as its neighbour. */}
          <div className={cn("grid grid-cols-1 items-start gap-4", pair && "xl:grid-cols-2")}>
            {run.input === null ? (
              <section aria-label="Entrée" className={PLACEHOLDER}>
                Ce run n'a pas reçu d'entrée.
              </section>
            ) : (
              <CodeView value={run.input} title="Entrée" filename={`run-${file}-input`} />
            )}
            {run.output !== null && (
              <CodeView value={run.output} title="Sortie" filename={`run-${file}-output`} />
            )}
            {error && <ErrorPanel error={run.error} title="Erreur du run" />}
          </div>
          {repeated && (
            <div className="grid w-fit max-w-full grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1 rounded-lg border border-dashed border-status-failed/40 px-3 py-2.5 text-sm text-muted-foreground">
              <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-status-failed" />
              <p>
                Erreur du run : la même que celle de l'étape{" "}
                <code className="font-mono text-xs wrap-anywhere text-foreground">
                  {repeated.key}
                </code>
                , montrée plus haut.
              </p>
              {/* Outlined: a touch screen has no hover to show it is a button. */}
              <Button
                variant="outline"
                size="xs"
                className="col-start-2 justify-self-start"
                onClick={() => setAgain(true)}
              >
                L'afficher ici aussi
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
