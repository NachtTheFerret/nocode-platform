import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowRight,
  Gauge,
  Inbox,
  List,
  Timer,
  TriangleAlert,
  Users,
  Workflow,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  useListEnvironmentRuns,
  useListEnvironmentWorkflows,
  useReadEnvironmentEngine,
} from "#src/api/generated/api";
import type { AdminWorkflows, EnvironmentState } from "#src/api/generated/api.schemas";
import { STATE_INTERVAL_MS } from "#src/components/app-sidebar";
import { useEnvironmentOf, useEnvironmentState } from "#src/components/environment-state";
import { LoadError, Loading } from "#src/components/load-state";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { RunStatusIcon, RunStatusLabel, STATUS_TEXT } from "#src/components/status";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import {
  ago,
  duration,
  failureOf,
  PROBLEM,
  problemOf,
  retryUnlessEnvironment,
} from "#src/lib/runs";
import { useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

// In `$environmentId/index.tsx` and not `$environmentId.tsx`: a route file whose name starts with
// `$` reloads the page of a browser test as it renders.
export const Route = createFileRoute("/projects/$projectId/environments/$environmentId/")({
  component: EnvironmentPage,
});

function EnvironmentPage() {
  const { projectId, environmentId } = Route.useParams();
  const { projects, project, environment } = useEnvironmentOf(projectId, environmentId);
  const state = useEnvironmentState(projectId, environmentId);
  const params = { projectId, environmentId };
  const crumbs = [
    { label: "Projets", link: { to: "/" } as const },
    {
      label: project?.name ?? "Projet",
      link: { to: "/projects/$projectId", params: { projectId } } as const,
    },
    { label: environment?.name ?? "Environnement" },
  ];

  if (!projects.data) {
    return (
      <>
        <PageHeader crumbs={crumbs} />
        <div className="space-y-4 p-6">
          <PageHeading>Environnement</PageHeading>
          {projects.isPending ? (
            <Loading>Chargement…</Loading>
          ) : (
            <LoadError onRetry={projects.refetch}>L'environnement n'a pas pu se charger.</LoadError>
          )}
        </div>
      </>
    );
  }
  if (!environment) {
    return (
      <>
        <PageHeader crumbs={crumbs} />
        <div className="space-y-4 p-6">
          <PageHeading>Environnement introuvable</PageHeading>
          <p>
            Cet environnement n'existe pas, ou plus.{" "}
            <Link to="/" className="underline underline-offset-4">
              Revenir aux projets
            </Link>
          </p>
        </div>
      </>
    );
  }

  // A failed check keeps the data of the one before, which no longer holds.
  const up = !state.isError && state.data?.state === "up" ? state.data : undefined;
  return (
    <>
      <title>{`${environment.name} · ${project?.name}`}</title>
      <PageHeader
        crumbs={crumbs}
        environment={environment.name}
        actions={
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={
              <Link to="/projects/$projectId/environments/$environmentId/runs" params={params} />
            }
          >
            <List aria-hidden /> Tous les runs
          </Button>
        }
      />
      <div className="space-y-6 p-6">
        <div className="flex flex-wrap items-baseline gap-3">
          <PageHeading>{environment.name}</PageHeading>
          <code className="font-mono text-xs text-muted-foreground">{environment.url}</code>
          {up && (
            <span className="text-xs text-muted-foreground">
              API d'administration v1, révision {up.revision}
            </span>
          )}
        </div>

        {state.isError ? (
          <LoadError onRetry={state.refetch}>
            L'outil n'a pas pu vérifier cet environnement.
          </LoadError>
        ) : state.data && state.data.state !== "up" ? (
          <p
            role="alert"
            className="rounded-lg border border-status-failed/40 bg-status-failed/10 p-4 text-status-failed"
          >
            {PROBLEM[state.data.state]}
            <span className="mt-1 block font-mono text-xs opacity-80">{state.data.message}</span>
          </p>
        ) : !up ? (
          <Loading>Vérification de l'environnement…</Loading>
        ) : (
          <>
            <Tiles state={up} />
            <Engine projectId={projectId} environmentId={environmentId} revision={up.revision} />
            <div className="grid gap-6 2xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <Workflows projectId={projectId} environmentId={environmentId} />
              <RecentFailures projectId={projectId} environmentId={environmentId} />
            </div>
          </>
        )}
      </div>
    </>
  );
}

function Tile({
  label,
  value,
  icon,
  tone,
  hint,
}: {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  tone?: string;
  hint?: string;
}) {
  return (
    <div className="rounded-xl border bg-card px-4 py-3">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className={cn("mt-1 font-mono text-2xl font-semibold tabular-nums", tone)}>{value}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** What needs a look, in numbers the project counted, never the page. */
function Tiles({ state }: { state: Extract<EnvironmentState, { state: "up" }> }) {
  const count = (status: string) => state.runs[status as keyof typeof state.runs] ?? 0;
  const dormant = count("sleeping") + count("waiting");
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Tile
        label="En cours"
        value={count("running")}
        icon={<RunStatusIcon status="running" />}
        tone={count("running") ? STATUS_TEXT.running : undefined}
      />
      <Tile label="En file" value={count("pending")} icon={<RunStatusIcon status="pending" />} />
      <Tile
        label="Dormants"
        value={dormant}
        icon={<RunStatusIcon status="waiting" />}
        hint={`${count("waiting")} en attente, ${count("sleeping")} en sommeil`}
      />
      <Tile label="En pause" value={count("paused")} icon={<RunStatusIcon status="paused" />} />
      {state.recent ? (
        <>
          <Tile
            label={`Échoués en ${state.recent.hours} h`}
            value={state.recent.failed}
            icon={<RunStatusIcon status="failed" />}
            tone={state.recent.failed ? STATUS_TEXT.failed : undefined}
          />
          <Tile
            label={`Lancés en ${state.recent.hours} h`}
            value={state.recent.runs}
            icon={<Timer aria-hidden className="size-4" />}
          />
        </>
      ) : (
        <>
          <Tile
            label="Échoués, depuis le début"
            value={count("failed")}
            icon={<RunStatusIcon status="failed" />}
          />
          <Tile
            label="Terminés, depuis le début"
            value={count("completed")}
            icon={<RunStatusIcon status="completed" />}
          />
        </>
      )}
    </div>
  );
}

/** How the engine is doing: its outbox, its late wake-ups, its leases, its workers. */
function Engine({
  projectId,
  environmentId,
  revision,
}: {
  projectId: string;
  environmentId: string;
  revision: number;
}) {
  const clock = useNow();
  const engine = useReadEnvironmentEngine(projectId, environmentId, {
    query: {
      refetchInterval: STATE_INTERVAL_MS,
      retry: retryUnlessEnvironment,
      enabled: revision >= 1,
    },
  });
  if (revision < 1 || problemOf(engine.error) === "outdated") {
    return (
      <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">
        Le projet ne donne pas l'état de son moteur : il sert la révision {revision} de l'API
        d'administration. Régénérez-le pour la révision 1.
      </p>
    );
  }
  if (!engine.data) {
    return engine.isPending ? (
      <Loading>Lecture du moteur…</Loading>
    ) : (
      <LoadError onRetry={engine.refetch}>{failureOf(engine.error)}</LoadError>
    );
  }
  const { outbox, overdue, leases, workers, openWaits, now } = engine.data;
  const at = now ? Date.parse(now) : clock;
  const bad =
    outbox.pending > 0 && outbox.oldest !== null && at - Date.parse(outbox.oldest) > 10_000;
  return (
    <section aria-labelledby="engine" className="rounded-xl border bg-card">
      <h2
        id="engine"
        tabIndex={-1}
        className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-semibold outline-none"
      >
        <Gauge aria-hidden className="size-4 text-muted-foreground" /> Moteur
      </h2>
      <dl className="grid grid-cols-2 gap-4 p-4 text-sm md:grid-cols-5">
        <Stat
          label="Émissions à distribuer"
          icon={<Inbox aria-hidden className="size-3.5" />}
          tone={bad ? STATUS_TEXT.waiting : undefined}
        >
          {outbox.pending}
          {bad && (
            <span className="ml-1 inline-flex items-center gap-1 text-xs">
              <TriangleAlert aria-hidden className="size-3.5" />
              en retard
            </span>
          )}
          {outbox.oldest && (
            <span className="ml-1 text-xs text-muted-foreground">
              la plus vieille {ago(outbox.oldest, at)}
            </span>
          )}
        </Stat>
        <Stat
          label={`Réveils en retard (plus de ${overdue.seconds} s)`}
          tone={overdue.runs ? STATUS_TEXT.waiting : undefined}
        >
          {overdue.runs}
          {overdue.oldest && (
            <span className="ml-1 text-xs text-muted-foreground">dû {ago(overdue.oldest, at)}</span>
          )}
        </Stat>
        <Stat label="Baux" tone={leases.expired ? STATUS_TEXT.failed : undefined}>
          {leases.running} en cours
          {leases.expired > 0 && `, ${leases.expired} expiré${leases.expired > 1 ? "s" : ""}`}
        </Stat>
        <Stat label="Workers qui tiennent un run" icon={<Users aria-hidden className="size-3.5" />}>
          {workers.length}
          {workers.length > 0 && (
            <span
              className="block truncate font-mono text-xs text-muted-foreground"
              title={workers.map((worker) => `${worker.worker} : ${worker.running}`).join("\n")}
            >
              {workers
                .map((worker) => `${worker.worker.slice(0, 15)} (${worker.running})`)
                .join(", ")}
            </span>
          )}
        </Stat>
        <Stat label="Attentes ouvertes">{openWaits}</Stat>
      </dl>
    </section>
  );
}

function Stat({
  label,
  icon,
  tone,
  children,
}: {
  label: string;
  icon?: ReactNode;
  tone?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1 text-xs text-muted-foreground">
        {icon}
        {label}
      </dt>
      <dd className={cn("mt-0.5 font-mono tabular-nums", tone)}>{children}</dd>
    </div>
  );
}

function Workflows({ projectId, environmentId }: { projectId: string; environmentId: string }) {
  // Read as often as the tiles: their numbers add up to theirs.
  const workflows = useListEnvironmentWorkflows(projectId, environmentId, {
    query: { refetchInterval: STATE_INTERVAL_MS, retry: retryUnlessEnvironment },
  });
  return (
    <section aria-labelledby="workflows" className="min-w-0 rounded-xl border bg-card">
      {/* Focusable: it takes the focus of a « Réessayer » that its data replaces. */}
      <h2
        id="workflows"
        tabIndex={-1}
        className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-semibold outline-none"
      >
        <Workflow aria-hidden className="size-4 text-muted-foreground" /> Workflows
      </h2>
      {!workflows.data ? (
        <div className="p-4">
          {workflows.isPending ? (
            <Loading>Chargement des workflows…</Loading>
          ) : (
            <LoadError onRetry={workflows.refetch}>{failureOf(workflows.error)}</LoadError>
          )}
        </div>
      ) : workflows.data.workflows.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          Aucun workflow : le projet n'en a synchronisé aucun.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <WorkflowsTable
            data={workflows.data}
            projectId={projectId}
            environmentId={environmentId}
          />
        </div>
      )}
    </section>
  );
}

function WorkflowsTable({
  data,
  projectId,
  environmentId,
}: {
  data: AdminWorkflows;
  projectId: string;
  environmentId: string;
}) {
  const active = data.workflows[0]?.counts === "active";
  // Before revision 1, no last run is given: a dash would say the workflow never ran.
  const lastRun = data.workflows.some((workflow) => workflow.lastRunAt !== undefined);
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-muted-foreground">
        <tr className="border-b">
          <th className="px-4 py-2 font-medium">Workflow</th>
          <th className="px-3 py-2 font-medium">Version</th>
          <th className="px-3 py-2 font-medium">Déclencheur</th>
          <th className="px-3 py-2 font-medium">{active ? "Actifs" : "Runs par statut"}</th>
          {active && <th className="px-3 py-2 text-right font-medium">24 h</th>}
          {active && <th className="px-3 py-2 text-right font-medium">Échecs 24 h</th>}
          {lastRun && <th className="px-3 py-2 font-medium">Dernier run</th>}
          <th className="px-3 py-2" />
        </tr>
      </thead>
      <tbody>
        {data.workflows.map((workflow) => {
          const current = workflow.versions.find(
            (version) => version.version === workflow.currentVersion,
          );
          const counts = Object.entries(workflow.runs).filter(([, count]) => (count ?? 0) > 0);
          return (
            <tr key={workflow.slug} className="border-b last:border-0 hover:bg-muted/40">
              <td className="px-4 py-2">
                <div className="font-mono text-[0.8rem]">{workflow.slug}</div>
                {workflow.name !== workflow.slug && (
                  <div className="text-xs text-muted-foreground">{workflow.name}</div>
                )}
                {!workflow.enabled && (
                  <span className="text-xs text-status-waiting">désactivé</span>
                )}
              </td>
              <td className="px-3 py-2 font-mono">
                v{workflow.currentVersion}
                {workflow.versions.length > 1 && (
                  <span
                    className="ml-1 text-xs text-muted-foreground"
                    title={workflow.versions
                      .map((version) => `v${version.version} : ${version.status}`)
                      .join("\n")}
                  >
                    +{workflow.versions.length - 1}
                  </span>
                )}
              </td>
              <td className="px-3 py-2 text-muted-foreground">{current?.trigger ?? "—"}</td>
              <td className="px-3 py-2">
                {counts.length === 0 ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <span className="flex flex-wrap gap-x-2">
                    {counts.map(([status, count]) => (
                      <span key={status} className="inline-flex items-center gap-1" title={status}>
                        <RunStatusLabel status={status} className="text-xs" />
                        <span className="font-mono text-xs">{count}</span>
                      </span>
                    ))}
                  </span>
                )}
              </td>
              {active && (
                <td className="px-3 py-2 text-right font-mono">{workflow.recent?.runs ?? 0}</td>
              )}
              {active && (
                <td
                  className={cn(
                    "px-3 py-2 text-right font-mono",
                    (workflow.recent?.failed ?? 0) > 0 && STATUS_TEXT.failed,
                  )}
                >
                  {workflow.recent?.failed ?? 0}
                </td>
              )}
              {lastRun && (
                <td className="px-3 py-2 text-muted-foreground">
                  <Time value={workflow.lastRunAt ?? null} />
                </td>
              )}
              <td className="px-3 py-2 text-right">
                <Link
                  to="/projects/$projectId/environments/$environmentId/runs"
                  params={{ projectId, environmentId }}
                  search={{ workflow: workflow.slug }}
                  aria-label={`Les runs de ${workflow.slug}`}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  Runs <ArrowRight aria-hidden className="size-3.5" />
                </Link>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function RecentFailures({
  projectId,
  environmentId,
}: {
  projectId: string;
  environmentId: string;
}) {
  const runs = useListEnvironmentRuns(
    projectId,
    environmentId,
    { status: "failed", limit: 8 },
    // Read as often as the tiles: a failure they count is listed.
    { query: { refetchInterval: STATE_INTERVAL_MS, retry: retryUnlessEnvironment } },
  );
  return (
    <section aria-labelledby="failures" className="min-w-0 rounded-xl border bg-card">
      {/* Focusable: it takes the focus of a « Réessayer » that its data replaces. */}
      <h2
        id="failures"
        tabIndex={-1}
        className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-semibold outline-none"
      >
        <RunStatusIcon status="failed" /> Derniers échecs
      </h2>
      {!runs.data ? (
        <div className="p-4">
          {runs.isPending ? (
            <Loading>Chargement…</Loading>
          ) : (
            <LoadError onRetry={runs.refetch}>{failureOf(runs.error)}</LoadError>
          )}
        </div>
      ) : runs.data.runs.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">Aucun run échoué.</p>
      ) : (
        <ul className="divide-y">
          {runs.data.runs.map((run) => (
            <li key={run.id}>
              <Link
                to="/projects/$projectId/environments/$environmentId/runs/$runId"
                params={{ projectId, environmentId, runId: run.id }}
                className="flex items-center gap-3 px-4 py-2 text-sm hover:bg-muted/40"
              >
                <RunStatusIcon status={run.status} />
                <span className="font-mono text-[0.8rem]">{run.workflow}</span>
                <span className="text-xs text-muted-foreground">v{run.version}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  <Time value={run.createdAt} /> · {duration(run.createdAt, run.finishedAt)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
