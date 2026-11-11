import { FINAL_STATUSES, type RunStatus } from "@repo/schemas";
import { Link } from "@tanstack/react-router";
import { Info, Maximize2, TriangleAlert, X } from "lucide-react";

import { useReadEnvironmentRun } from "#src/api/generated/api";
import { ShortId } from "#src/components/copy-button";
import { JsonPreview } from "#src/components/json-preview";
import { LoadError, Loading } from "#src/components/load-state";
import { RunStatusPill, StepRoleIcon, StepStatusIcon } from "#src/components/status";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { usePreferences } from "#src/lib/preferences";
import {
  diagnosis,
  duration,
  failureOf,
  isClientError,
  retryUnlessEnvironment,
} from "#src/lib/runs";
import { useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** A run that is not finished is read again this often, while its tab is visible. */
export const RUN_INTERVAL_MS = 2000;

/** The steps the pane lists: the page of the run has them all. */
const SHOWN_STEPS = 40;

const count = new Intl.NumberFormat("fr-FR");

/** Its status, when the platform refused the read: a run the environment does not have is 404. */
function statusOf(error: unknown) {
  return (error as { status?: number } | null)?.status;
}

const TONE: Record<string, string> = {
  neutral: "bg-muted/60",
  info: "bg-status-running/10",
  warning: "bg-status-waiting/12",
  danger: "bg-status-failed/12",
  success: "bg-status-completed/12",
};

/**
 * The run chosen in the list, beside it: why it is where it is, its steps, what it received. The
 * page of the run has the rest.
 */
export function RunPeek({
  projectId,
  environmentId,
  runId,
  onClose,
}: {
  projectId: string;
  environmentId: string;
  runId: string;
  onClose: () => void;
}) {
  const run = useReadEnvironmentRun(projectId, environmentId, runId, {
    query: {
      retry: retryUnlessEnvironment,
      // A finished run will not move, nor will one the platform refused (4xx) appear.
      refetchInterval: (query) =>
        (query.state.data && FINAL_STATUSES.includes(query.state.data.status as RunStatus)) ||
        isClientError(query.state.error)
          ? false
          : RUN_INTERVAL_MS,
    },
  });
  // The clock of Postgres when the run was read, as on the page of the run; the browser's before.
  const clock = useNow();
  const now = run.data?.now ? Date.parse(run.data.now) : clock;
  const steps = run.data?.steps.length ?? 0;
  const more = steps - SHOWN_STEPS;
  const params = { projectId, environmentId, runId };
  return (
    <aside aria-label="Le run choisi" className="flex min-h-0 flex-col border-l bg-card">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
          Run
        </span>
        <ShortId id={runId} />
        <span className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Ouvrir en pleine page"
            title="Ouvrir en pleine page (Entrée)"
            nativeButton={false}
            render={
              <Link
                to="/projects/$projectId/environments/$environmentId/runs/$runId"
                params={params}
              />
            }
          >
            <Maximize2 aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Fermer le panneau"
            title="Fermer (Échap)"
            onClick={onClose}
          >
            <X aria-hidden />
          </Button>
        </span>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {!run.data ? (
          run.isPending ? (
            <Loading>Chargement du run…</Loading>
          ) : (
            <LoadError onRetry={run.refetch}>
              {statusOf(run.error) === 404
                ? "Cet environnement n'a pas de run avec cet identifiant."
                : failureOf(run.error)}
            </LoadError>
          )
        ) : (
          <>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-mono text-sm font-semibold">{run.data.workflow}</h2>
                <span className="font-mono text-xs text-muted-foreground">v{run.data.version}</span>
                <RunStatusPill status={run.data.status} />
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                <dt className="text-muted-foreground">Démarré</dt>
                <dd>
                  <Time value={run.data.createdAt} />
                </dd>
                <dt className="text-muted-foreground">Durée</dt>
                <dd className="font-mono">
                  {duration(run.data.createdAt, run.data.finishedAt, now)}
                </dd>
                {run.data.trigger && (
                  <>
                    <dt className="text-muted-foreground">Déclenché par</dt>
                    <dd className="font-mono">
                      {run.data.trigger.event ?? run.data.trigger.occurrenceId}
                    </dd>
                  </>
                )}
              </dl>
            </div>
            {run.isError && (
              <p role="status" className="text-xs text-status-waiting">
                {failureOf(run.error)} : il est montré tel qu'il était.
              </p>
            )}
            <Diagnosis run={run.data} />
            <section aria-label="Étapes" className="space-y-1">
              <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
                Étapes ({run.data.truncated ? "2 000 premières" : count.format(steps)})
              </h3>
              {steps === 0 ? (
                <p className="text-xs text-muted-foreground">Aucune étape pour l'instant.</p>
              ) : (
                <ol className="space-y-0.5">
                  {run.data.steps.slice(0, SHOWN_STEPS).map((step) => (
                    <li key={step.key}>
                      <Link
                        to="/projects/$projectId/environments/$environmentId/runs/$runId"
                        params={params}
                        search={{ step: step.key }}
                        className="flex items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/60"
                      >
                        <StepStatusIcon status={step.status} className="size-3.5" />
                        <StepRoleIcon step={step} />
                        <span className="min-w-0 flex-1 truncate font-mono">{step.key}</span>
                        {step.attempts > 1 && (
                          <span className="rounded border px-1 font-mono text-[0.65rem] text-muted-foreground">
                            {step.attempts} essais
                          </span>
                        )}
                        <span className="font-mono text-muted-foreground">
                          {duration(step.startedAt, step.finishedAt, now)}
                        </span>
                      </Link>
                    </li>
                  ))}
                  {more > 0 && (
                    <li className="px-1.5 text-xs text-muted-foreground">
                      {`… ${count.format(more)} ${more > 1 ? "autres" : "autre"} sur la page du run.`}
                    </li>
                  )}
                </ol>
              )}
            </section>
            <section aria-label="Entrée" className="space-y-1">
              <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
                Entrée
              </h3>
              <JsonPreview value={run.data.input} />
            </section>
            {run.data.output !== null && (
              <section aria-label="Sortie" className="space-y-1">
                <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
                  Sortie
                </h3>
                <JsonPreview value={run.data.output} />
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

/** Why a run that is not finished is where it is, in a sentence. */
export function Diagnosis({
  run,
  className,
}: {
  run: Parameters<typeof diagnosis>[0];
  className?: string;
}) {
  // The clock of Postgres when the run was read: the delays of the engine follow it.
  const clock = useNow();
  const { timeZone } = usePreferences();
  const found = diagnosis(run, run.now ? Date.parse(run.now) : clock, timeZone);
  if (!found) {
    return null;
  }
  const Icon = found.tone === "danger" || found.tone === "warning" ? TriangleAlert : Info;
  return (
    <p
      className={cn(
        "flex items-start gap-2 rounded-md px-3 py-2 text-sm",
        TONE[found.tone],
        className,
      )}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{found.text}</span>
    </p>
  );
}
