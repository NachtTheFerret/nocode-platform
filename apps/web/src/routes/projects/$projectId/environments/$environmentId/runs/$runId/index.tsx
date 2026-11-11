import { FINAL_STATUSES, type RunStatus } from "@repo/schemas";
import { createFileRoute, Link } from "@tanstack/react-router";
import { List } from "lucide-react";
import { type ReactNode, useState } from "react";
import { z } from "zod";

import { useReadEnvironmentRun, useReadEnvironmentStep } from "#src/api/generated/api";
import type { AdminRun } from "#src/api/generated/api.schemas";
import { CodeView } from "#src/components/code-view";
import { CopyButton } from "#src/components/copy-button";
import { useEnvironmentOf } from "#src/components/environment-state";
import { ErrorPanel } from "#src/components/error-panel";
import { LoadError, Loading } from "#src/components/load-state";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { Diagnosis, RUN_INTERVAL_MS } from "#src/components/run-peek";
import { RunTimeline } from "#src/components/run-timeline";
import { RunStatusPill, StepRoleIcon, StepStatusIcon } from "#src/components/status";
import { Time } from "#src/components/time";
import { Badge } from "#src/components/ui/badge";
import { Button } from "#src/components/ui/button";
import { Segmented } from "#src/components/ui/segmented";
import { usePreferences } from "#src/lib/preferences";
import {
  duration,
  failureOf,
  isClientError,
  retryUnlessEnvironment,
  roleOf,
  runStatus,
  STEP_ROLE,
  STEP_STATUS,
} from "#src/lib/runs";
import { absolute, useNow } from "#src/lib/time";

const count = new Intl.NumberFormat("fr-FR");

const isFinal = (status: string) => FINAL_STATUSES.includes(status as RunStatus);
const moves = (status: string) => status === "pending" || status === "running";

// In `$runId/index.tsx` and not `$runId.tsx`: a route file whose name starts with `$` reloads the
// page of a browser test as it renders.
export const Route = createFileRoute(
  "/projects/$projectId/environments/$environmentId/runs/$runId/",
)({
  validateSearch: z.object({ step: z.string().optional().catch(undefined) }),
  component: RunPage,
});

function RunPage() {
  const { projectId, environmentId, runId } = Route.useParams();
  const { step } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { project, environment } = useEnvironmentOf(projectId, environmentId);
  const clock = useNow();
  const run = useReadEnvironmentRun(projectId, environmentId, runId, {
    query: {
      retry: retryUnlessEnvironment,
      // A finished run will not move, nor will a run the platform refused (4xx) appear.
      refetchInterval: (query) =>
        (query.state.data && isFinal(query.state.data.status)) || isClientError(query.state.error)
          ? false
          : RUN_INTERVAL_MS,
    },
  });
  const params = { projectId, environmentId };
  const crumbs = [
    { label: "Projets", link: { to: "/" } as const },
    {
      label: project?.name ?? "Projet",
      link: { to: "/projects/$projectId", params: { projectId } } as const,
    },
    {
      label: environment?.name ?? "Environnement",
      link: { to: "/projects/$projectId/environments/$environmentId", params } as const,
    },
    {
      label: "Runs",
      link: { to: "/projects/$projectId/environments/$environmentId/runs", params } as const,
    },
    { label: <code className="font-mono text-xs">{runId.slice(0, 8)}…</code> },
  ];
  const header = (
    <PageHeader
      crumbs={crumbs}
      environment={environment?.name}
      actions={
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={
            <Link
              to="/projects/$projectId/environments/$environmentId/runs"
              params={params}
              search={{ run: runId }}
            />
          }
        >
          <List aria-hidden /> Dans la liste
        </Button>
      }
    />
  );

  // The heading comes before what loads: it takes the focus after a navigation. The data is tested
  // first: a read that fails later keeps the run as it was, and says so.
  if (!run.data) {
    const status = (run.error as { status?: number } | null)?.status;
    // A 400 is the platform refusing the ids of the link, before it asks the environment.
    const missing =
      status === 404
        ? "Cet environnement n'a pas de run avec cet identifiant."
        : status === 400
          ? "Ce lien ne désigne aucun run : son identifiant n'est pas valide."
          : undefined;
    return (
      <>
        {header}
        <div className="space-y-4 p-6">
          <PageHeading>{missing ? "Run introuvable" : "Run"}</PageHeading>
          {run.isPending ? (
            <Loading>Chargement du run…</Loading>
          ) : missing ? (
            <p>{missing}</p>
          ) : (
            <LoadError onRetry={run.refetch}>{failureOf(run.error)}</LoadError>
          )}
        </div>
      </>
    );
  }

  const data = run.data;
  // The clock of Postgres at the last read (every 2 s while the run moves): the engine's clock.
  const now = data.now ? Date.parse(data.now) : clock;
  const status = runStatus(data.status);
  const chosen = step ?? data.steps.findLast((candidate) => candidate.status === "failed")?.key;
  return (
    <>
      <title>{`${data.workflow} · ${status.label}`}</title>
      {header}
      <div className="space-y-4 p-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <PageHeading className="font-mono text-xl">
              {data.workflow} <span className="text-muted-foreground">· v{data.version}</span>
            </PageHeading>
            <RunStatusPill status={data.status} />
            <span className="inline-flex items-center gap-0.5">
              <code className="font-mono text-xs text-muted-foreground">{data.id}</code>
              <CopyButton value={data.id} label="Copier l'identifiant du run" />
            </span>
          </div>
          {run.isError && (
            <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone="danger">{failureOf(run.error)}</Badge>
              Le run n'a pas pu être relu : il est montré tel qu'il était.
            </p>
          )}
          <Facts run={data} now={now} />
          <Diagnosis run={data} />
        </div>

        <div className="grid gap-4 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <RunTimeline
            run={data}
            now={now}
            selected={chosen}
            onSelect={(key) => navigate({ search: { step: key }, replace: true })}
          />
          <div className="min-w-0 space-y-4">
            {chosen ? (
              <StepDetail
                // One step, one set of blocks: the folds and the selection of a step are its own.
                key={`${runId}:${chosen}`}
                projectId={projectId}
                environmentId={environmentId}
                runId={runId}
                stepKey={chosen}
                run={data}
                now={now}
              />
            ) : (
              <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                Choisissez une étape dans la chronologie pour voir ce sur quoi elle a travaillé.
              </p>
            )}
          </div>
        </div>

        <RunValues key={data.id} run={data} />
      </div>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate font-mono text-[0.8rem]">{children}</dd>
    </div>
  );
}

/** Everything the admin API says of the run, nothing left out. */
function Facts({ run, now }: { run: AdminRun; now: number }) {
  const { timeZone } = usePreferences();
  // The steps of the flow, as the chip « Étape » of the timeline counts them: an emission and a
  // compensation are rows of the journal, not steps. A run cut at 2,000 rows has at least these.
  const steps = run.steps.filter((step) => roleOf(step) === "step");
  const attempts = steps.reduce((sum, step) => sum + step.attempts, 0);
  const atLeast = (value: number) => `${run.truncated ? "au moins " : ""}${count.format(value)}`;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-lg border bg-card px-4 py-3 md:grid-cols-4 xl:grid-cols-8">
      <Fact label="Démarré">
        <span title={run.createdAt ?? ""}>
          {run.createdAt ? absolute(run.createdAt, timeZone, { milliseconds: true }) : "—"}
        </span>
      </Fact>
      <Fact label="Fini">
        <span title={run.finishedAt ?? ""}>
          {run.finishedAt ? absolute(run.finishedAt, timeZone, { milliseconds: true }) : "—"}
        </span>
      </Fact>
      <Fact label="Durée totale">
        <span title="De sa création à sa fin, file, sommeils et attentes compris">
          {duration(run.createdAt, run.finishedAt, now)}
        </span>
      </Fact>
      <Fact label="Étapes · essais">
        {atLeast(steps.length)} · {atLeast(attempts)}
      </Fact>
      <Fact label="Prochain réveil">
        <Time value={run.wakeAt} />
      </Fact>
      <Fact label="Déclenché par">
        {run.trigger ? (
          <span title={run.trigger.occurrenceId}>
            {run.trigger.event ?? run.trigger.occurrenceId}
          </span>
        ) : (
          <span className="text-muted-foreground">un appel</span>
        )}
      </Fact>
      <Fact label="Clé d'idempotence">
        {run.idempotencyKey ? (
          <span title={run.idempotencyKey}>{run.idempotencyKey}</span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </Fact>
      <Fact label="Worker · bail">
        {run.leaseOwner ? (
          <span title={run.leaseOwner}>
            {run.leaseOwner} · <Time value={run.leaseUntil} />
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </Fact>
    </dl>
  );
}

function StepDetail({
  projectId,
  environmentId,
  runId,
  stepKey,
  run,
  now,
}: {
  projectId: string;
  environmentId: string;
  runId: string;
  stepKey: string;
  run: AdminRun;
  /** The clock of the engine, which the timeline measures with too. */
  now: number;
}) {
  const summary = run.steps.find((candidate) => candidate.key === stepKey);
  // A step that moves is read again with its run, and once more after: the read that finds it
  // ended may come after that of the run, which then reads it no more.
  const moving = summary !== undefined && moves(summary.status) && !isFinal(run.status);
  // The key is a segment of the path: an emission's `#1` would be cut off as a fragment, and a
  // `/` or a `?` would read another path.
  const step = useReadEnvironmentStep(
    projectId,
    environmentId,
    runId,
    encodeURIComponent(stepKey),
    {
      query: {
        retry: retryUnlessEnvironment,
        refetchInterval: (query) =>
          moving ||
          (summary !== undefined &&
            query.state.data !== undefined &&
            query.state.data.status !== summary.status)
            ? RUN_INTERVAL_MS
            : false,
      },
    },
  );
  const missing = (step.error as { status?: number } | null)?.status === 404;
  const file = `${runId.slice(0, 8)}-${stepKey.replaceAll(/[^\w.-]+/g, "_")}`;
  return (
    <section aria-labelledby="step" className="space-y-3 rounded-lg border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        {summary && <StepStatusIcon status={summary.status} />}
        {summary && <StepRoleIcon step={summary} />}
        <h2 id="step" className="font-mono text-sm font-semibold break-all">
          {stepKey}
        </h2>
        {summary && (
          <span className="text-xs text-muted-foreground">
            {STEP_ROLE[roleOf(summary)]} · {STEP_STATUS[summary.status]?.label ?? summary.status} ·{" "}
            {duration(summary.startedAt, summary.finishedAt, now)}
            {summary.kind === "step" &&
              ` · ${summary.attempts} essai${summary.attempts > 1 ? "s" : ""}`}
          </span>
        )}
        <CopyButton value={stepKey} label="Copier la clé de l'étape" />
      </div>
      {summary && summary.attempts > 1 && summary.status === "completed" && (
        <p className="text-xs text-status-waiting">
          Réussie au {summary.attempts}ᵉ essai : le moteur ne garde pas les erreurs des essais
          précédents.
        </p>
      )}
      {!step.data ? (
        step.isPending ? (
          <Loading>Chargement de l'étape…</Loading>
        ) : missing ? (
          <p className="text-sm">Ce run n'a pas d'étape avec cette clé.</p>
        ) : (
          <LoadError onRetry={step.refetch}>{failureOf(step.error)}</LoadError>
        )
      ) : (
        <>
          {step.data.event && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              <dt className="text-muted-foreground">Événement attendu</dt>
              <dd className="font-mono">{step.data.event}</dd>
              {moves(step.data.status) ? (
                <>
                  <dt className="text-muted-foreground">Abandonne</dt>
                  <dd>
                    <Time value={step.data.wakeAt} />
                  </dd>
                  <dt className="text-muted-foreground">Émission reçue</dt>
                  <dd>pas encore</dd>
                </>
              ) : (
                <>
                  {/* An ended wait keeps its deadline, which is no longer one. */}
                  <dt className="text-muted-foreground">Émission reçue</dt>
                  {step.data.matchedOccurrenceId ? (
                    <dd className="font-mono">{step.data.matchedOccurrenceId}</dd>
                  ) : (
                    <dd>
                      {step.data.status === "completed" ? "aucune : délai dépassé" : "aucune"}
                    </dd>
                  )}
                </>
              )}
            </dl>
          )}
          {step.data.match !== null && (
            <CodeView
              value={step.data.match}
              title="Ce que l'événement doit contenir"
              filename={`${file}-match`}
            />
          )}
          {step.data.input !== null && (
            <CodeView
              value={step.data.input}
              title="Ce sur quoi elle a travaillé"
              filename={`${file}-input`}
            />
          )}
          {step.data.output !== null && (
            <CodeView
              value={step.data.output}
              title="Ce qu'elle a rendu"
              filename={`${file}-output`}
            />
          )}
          {step.data.error !== null && <ErrorPanel error={step.data.error} title="Son erreur" />}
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

/** What the run received, gave and how it failed, and the whole answer of the API. */
function RunValues({ run }: { run: AdminRun }) {
  const [view, setView] = useState<"values" | "raw">("values");
  const file = run.id.slice(0, 8);
  return (
    <section aria-labelledby="values" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="values" className="text-sm font-semibold">
          Valeurs du run
        </h2>
        <Segmented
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
        <div className="grid gap-4 xl:grid-cols-2">
          <CodeView value={run.input} title="Entrée" filename={`run-${file}-input`} />
          {run.output !== null && (
            <CodeView value={run.output} title="Sortie" filename={`run-${file}-output`} />
          )}
          {run.error !== null && <ErrorPanel error={run.error} title="Erreur du run" />}
        </div>
      )}
    </section>
  );
}
