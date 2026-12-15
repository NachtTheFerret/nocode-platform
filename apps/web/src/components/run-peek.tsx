import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronUp, Maximize2, X } from "lucide-react";

import { LongValue, ShortId } from "#src/components/copy-button";
import { JsonPreview } from "#src/components/json-preview";
import { QueryState, StaleNotice } from "#src/components/load-state";
import { Diagnosis } from "#src/components/run/diagnosis";
import { useRunVersion } from "#src/components/run/use-run-version";
import { RunStatusPill, StepRoleIcon, StepStatusIcon } from "#src/components/status";
import { Time } from "#src/components/time";
import { IconButton } from "#src/components/ui/icon-button";
import { formatCount, plural } from "#src/lib/format";
import { type EnvironmentPlace, runLink } from "#src/lib/links";
import { useRun } from "#src/lib/run-queries";
import {
  isClientError,
  isFinal,
  NO_STEPS_YET,
  NO_SUCH_RUN,
  STALE_RUN,
  stepEnd,
} from "#src/lib/runs";
import { duration, useEngineNow } from "#src/lib/time";

/** The steps the pane lists: the page of the run has them all. */
const SHOWN_STEPS = 40;

/** The label of a part of the pane: « Run », « Étapes », « Entrée », « Sortie ». */
const LABEL = "text-xs font-medium tracking-wider text-muted-foreground uppercase";

/**
 * The run chosen in the list, beside it or over it: why it is where it is, its steps, what it
 * received. The page of the run has the rest. As tall as what holds it, it scrolls on its own; its
 * buttons go from run to run as j and k do, for a finger or a mouse.
 */
export function RunPeek({
  place,
  environment,
  runId,
  onClose,
  onMove,
  hasPrevious,
  hasNext,
}: {
  place: EnvironmentPlace;
  /** Its name, for what the pane says of it. */
  environment: string;
  runId: string;
  onClose: () => void;
  /** To the run `by` rows away in the list. */
  onMove: (by: number) => void;
  hasPrevious: boolean;
  hasNext: boolean;
}) {
  // The same read as the page of the run, and the same pace: they share its cache.
  const run = useRun(place.projectId, place.environmentId, runId);
  const version = useRunVersion(place, run.data);
  // The clock of Postgres when the run was read, as on the page of the run; the browser's before.
  const now = useEngineNow(run.data?.now);
  const steps = run.data?.steps.length ?? 0;
  const more = steps - SHOWN_STEPS;
  const ids = { ...place, runId };
  return (
    <aside
      aria-label="Le run choisi"
      className="flex h-full min-h-0 min-w-0 flex-col border-l bg-card"
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className={LABEL}>Run</span>
        <ShortId id={runId} />
        <span className="ml-auto flex items-center gap-1">
          {/* Off at an end, said by `aria-disabled` only: a disabled button of Base UI keeps the
              focus but swallows every key, Escape and j included. */}
          <IconButton
            size="icon-sm"
            label="Run précédent"
            shortcut="previous"
            aria-disabled={!hasPrevious || undefined}
            onClick={() => hasPrevious && onMove(-1)}
          >
            <ChevronUp aria-hidden />
          </IconButton>
          <IconButton
            size="icon-sm"
            label="Run suivant"
            shortcut="next"
            aria-disabled={!hasNext || undefined}
            onClick={() => hasNext && onMove(1)}
          >
            <ChevronDown aria-hidden />
          </IconButton>
          <IconButton
            size="icon-sm"
            label="Ouvrir en pleine page"
            shortcut="open"
            nativeButton={false}
            render={<Link {...runLink(ids)} />}
          >
            <Maximize2 aria-hidden />
          </IconButton>
          <IconButton size="icon-sm" label="Fermer le panneau" shortcut="close" onClick={onClose}>
            <X aria-hidden />
          </IconButton>
        </span>
      </div>
      {/* Its own scroll, which never hands over to the page's at its ends. Loading and failures at
          the size of the pane. */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3 text-sm">
        {/* A run the environment does not have is said without a retry: it would not come. */}
        <QueryState
          query={run}
          loading="Chargement du run…"
          missing={(error) => (isClientError(error) ? NO_SUCH_RUN : undefined)}
        >
          {(data) => (
            <>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="min-w-0 font-mono text-sm font-semibold break-all">
                    {data.workflow}
                  </h2>
                  <span className="font-mono text-xs text-muted-foreground">v{data.version}</span>
                  <RunStatusPill key={data.id} status={data.status} live={!isFinal(data.status)} />
                </div>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
                  <dt className="text-muted-foreground">Démarré</dt>
                  <dd>
                    <Time value={data.createdAt} />
                  </dd>
                  <dt className="text-muted-foreground">Durée</dt>
                  <dd className="font-mono">{duration(data.createdAt, data.finishedAt, now)}</dd>
                  {data.trigger && (
                    <>
                      <dt className="text-muted-foreground">Déclenché par</dt>
                      <dd className="min-w-0 font-mono">
                        {data.trigger.event ?? (
                          <LongValue
                            value={data.trigger.occurrenceId}
                            label="Copier l'identifiant de l'émission"
                          />
                        )}
                      </dd>
                    </>
                  )}
                </dl>
              </div>
              <StaleNotice query={run} className="text-xs">
                {STALE_RUN}
              </StaleNotice>
              <Diagnosis
                run={data}
                absentIn={version.absent ? environment : undefined}
                className="text-xs"
              />
              <section aria-label="Étapes" className="space-y-1">
                <h3 className={LABEL}>
                  Étapes ({data.truncated ? "2 000 premières" : formatCount(steps)})
                </h3>
                {steps === 0 ? (
                  <p className="text-xs text-muted-foreground">{NO_STEPS_YET}</p>
                ) : (
                  <ol className="space-y-0.5">
                    {data.steps.slice(0, SHOWN_STEPS).map((step) => (
                      <li key={step.key}>
                        <Link
                          {...runLink(ids, { step: step.key })}
                          className="flex min-h-[max(1.5rem,24px)] items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/60 active:bg-muted/60 pointer-coarse:min-h-11"
                        >
                          <StepStatusIcon status={step.status} className="size-3.5" />
                          <StepRoleIcon step={step} />
                          <span className="min-w-0 flex-1 truncate font-mono">{step.key}</span>
                          {step.attempts > 1 && (
                            <span className="shrink-0 rounded border px-1 font-mono text-[0.7rem] text-muted-foreground">
                              {step.attempts} essais
                            </span>
                          )}
                          <span className="shrink-0 font-mono text-muted-foreground">
                            {duration(step.startedAt, stepEnd(step), now)}
                          </span>
                        </Link>
                      </li>
                    ))}
                    {more > 0 && (
                      <li className="px-1.5 text-xs text-muted-foreground">
                        {`… ${formatCount(more)} ${plural(more, "autre")} sur la page du run.`}
                      </li>
                    )}
                  </ol>
                )}
              </section>
              <section aria-label="Entrée" className="space-y-1">
                <h3 className={LABEL}>Entrée</h3>
                <JsonPreview value={data.input} wrap />
              </section>
              {data.output !== null && (
                <section aria-label="Sortie" className="space-y-1">
                  <h3 className={LABEL}>Sortie</h3>
                  <JsonPreview value={data.output} wrap />
                </section>
              )}
            </>
          )}
        </QueryState>
      </div>
    </aside>
  );
}
