import { FINAL_STATUSES, type RunStatus } from "@repo/schemas";
import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";

import { useReadEnvironmentRun, useReadEnvironmentStep } from "#src/api/generated/api";
import type { AdminRun } from "#src/api/generated/api.schemas";
import { LoadError, Loading } from "#src/components/load-state";
import { Badge } from "#src/components/ui/badge";
import {
  ago,
  duration,
  failureOf,
  retryUnlessEnvironment,
  runStatus,
  STEP_KIND,
  STEP_STATUS,
} from "#src/lib/runs";
import { cn } from "#src/lib/utils";

// In `$runId/index.tsx` and not `$runId.tsx`: a route file whose name starts with `$` reloads the
// page of a browser test as it renders.
export const Route = createFileRoute(
  "/projects/$projectId/environments/$environmentId/runs/$runId/",
)({
  validateSearch: z.object({ step: z.string().optional() }),
  component: RunPage,
});

/** A run that is not finished is read again this often, while its tab is visible. */
const RUN_INTERVAL_MS = 2000;

function RunPage() {
  const { projectId, environmentId, runId } = Route.useParams();
  const { step } = Route.useSearch();
  const run = useReadEnvironmentRun(projectId, environmentId, runId, {
    query: {
      retry: retryUnlessEnvironment,
      refetchInterval: (query) =>
        query.state.data && FINAL_STATUSES.includes(query.state.data.status as RunStatus)
          ? false
          : RUN_INTERVAL_MS,
    },
  });

  const back = (
    <p className="text-sm">
      <Link
        to="/projects/$projectId"
        params={{ projectId }}
        search={{ env: environmentId }}
        className="text-muted-foreground underline-offset-4 hover:underline"
      >
        ← Les runs
      </Link>
    </p>
  );
  // The heading comes before what loads: it takes the focus after a navigation.
  if (run.isPending) {
    return (
      <>
        {back}
        <h1 tabIndex={-1} className="text-2xl font-medium outline-none">
          Run
        </h1>
        <Loading>Chargement du run…</Loading>
      </>
    );
  }
  if (!run.data) {
    const missing = (run.error as { status?: number }).status === 404;
    return (
      <>
        {back}
        <h1 tabIndex={-1} className="text-2xl font-medium outline-none">
          {missing ? "Run introuvable" : "Run"}
        </h1>
        {missing ? (
          <p>Cet environnement n'a pas de run avec cet identifiant.</p>
        ) : (
          <LoadError onRetry={run.refetch}>{failureOf(run.error)}</LoadError>
        )}
      </>
    );
  }
  const status = runStatus(run.data.status);
  return (
    <>
      <title>{`${run.data.workflow} · ${status.label}`}</title>
      {back}
      <div className="flex flex-wrap items-center gap-3">
        <h1 tabIndex={-1} className="text-2xl font-medium outline-none">
          {run.data.workflow} · v{run.data.version}
        </h1>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      {run.isError && (
        // The run stays as it was last read; the next read may find the environment again.
        <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone="danger">{failureOf(run.error)}</Badge>
          Le run n'a pas pu être relu : il est montré tel qu'il était.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Démarré {ago(run.data.createdAt)} · {duration(run.data.createdAt, run.data.finishedAt)}
        {run.data.wakeAt && !run.data.finishedAt && <> · reprend {ago(run.data.wakeAt)}</>}
      </p>
      <Values run={run.data} />
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Timeline run={run.data} selected={step} />
        {step !== undefined && (
          <StepDetail
            projectId={projectId}
            environmentId={environmentId}
            runId={runId}
            stepKey={step}
          />
        )}
      </div>
    </>
  );
}

function Values({ run }: { run: AdminRun }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Value label="Entrée" value={run.input} />
      {run.output !== null && <Value label="Sortie" value={run.output} />}
      {run.error !== null && <ErrorValue error={run.error} />}
    </div>
  );
}

function Timeline({ run, selected }: { run: AdminRun; selected: string | undefined }) {
  return (
    <section aria-labelledby="timeline" className="space-y-2">
      <h2 id="timeline" className="font-medium">
        Étapes
      </h2>
      {run.steps.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucune étape pour l'instant.</p>
      ) : (
        <ol className="space-y-1">
          {run.steps.map((item) => {
            const status = STEP_STATUS[item.status] ?? { label: item.status, tone: "neutral" };
            return (
              <li key={item.key}>
                <Link
                  from="/projects/$projectId/environments/$environmentId/runs/$runId/"
                  search={{ step: item.key }}
                  aria-current={item.key === selected ? "true" : undefined}
                  className={cn(
                    "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted",
                    item.key === selected && "bg-muted",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate font-mono">{item.key}</span>
                  <span className="text-muted-foreground">
                    {item.kind === "step"
                      ? `${item.attempts} ${item.attempts > 1 ? "essais" : "essai"}`
                      : STEP_KIND[item.kind]}{" "}
                    · {duration(item.startedAt, item.finishedAt)}
                  </span>
                  <Badge tone={status.tone}>{status.label}</Badge>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
      {run.truncated && (
        <p className="text-sm text-muted-foreground">
          Seules les 2 000 premières étapes sont montrées.
        </p>
      )}
    </section>
  );
}

function StepDetail({
  projectId,
  environmentId,
  runId,
  stepKey,
}: {
  projectId: string;
  environmentId: string;
  runId: string;
  stepKey: string;
}) {
  const step = useReadEnvironmentStep(projectId, environmentId, runId, stepKey, {
    query: { retry: retryUnlessEnvironment },
  });
  return (
    <section aria-labelledby="step" className="space-y-3">
      <h2 id="step" className="font-mono font-medium">
        {stepKey}
      </h2>
      {step.isPending ? (
        <Loading>Chargement de l'étape…</Loading>
      ) : step.isError ? (
        <LoadError onRetry={step.refetch}>{failureOf(step.error)}</LoadError>
      ) : (
        <>
          {step.data.event && (
            <p className="text-sm">
              Attend <span className="font-mono">{step.data.event}</span>
              {step.data.wakeAt && <>, jusqu'à {new Date(step.data.wakeAt).toLocaleString("fr")}</>}
            </p>
          )}
          {step.data.match !== null && (
            <Value label="Ce que l'événement doit contenir" value={step.data.match} />
          )}
          {step.data.input !== null && (
            <Value label="Ce sur quoi elle a travaillé" value={step.data.input} />
          )}
          {step.data.output !== null && (
            <Value label="Ce qu'elle a rendu" value={step.data.output} />
          )}
          {step.data.error !== null && <ErrorValue error={step.data.error} />}
          {/* A transaction that gives no value, a step with no `input`: nothing to show. */}
          {!step.data.event &&
            step.data.match === null &&
            step.data.input === null &&
            step.data.output === null &&
            step.data.error === null && (
              <p className="text-sm text-muted-foreground">
                Le journal n'a rien gardé d'autre de cette étape.
              </p>
            )}
        </>
      )}
    </section>
  );
}

/** A value of the journal, as JSON: never as HTML. */
function Value({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="min-w-0 space-y-1">
      <h3 className="text-sm text-muted-foreground">{label}</h3>
      <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

/** An error of the journal: its message, and its stack folded away. */
function ErrorValue({ error }: { error: unknown }) {
  const { message, stack, ...rest } = (error ?? {}) as { message?: unknown; stack?: unknown };
  return (
    <div className="min-w-0 space-y-1">
      <h3 className="text-sm text-muted-foreground">Erreur</h3>
      <p className="text-sm text-destructive">
        {typeof message === "string" ? message : JSON.stringify(error)}
      </p>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Détails techniques</summary>
        <pre className="mt-1 overflow-x-auto rounded-md bg-muted p-3">
          {typeof stack === "string" ? stack : JSON.stringify(rest, null, 2)}
        </pre>
      </details>
    </div>
  );
}
