import { Link } from "@tanstack/react-router";
import { Ban, Hourglass } from "lucide-react";
import type { ReactNode } from "react";

import {
  useListEnvironmentRuns,
  useListEnvironmentWorkflows,
  useReadApplicationRoutes,
  useReadEnvironmentPlan,
} from "#src/api/generated/api";
import type {
  AdminWorkflows,
  Environment,
  EnvironmentPlan,
  Project,
} from "#src/api/generated/api.schemas";
import { type FluxRow, fluxGraph } from "#src/components/flux/graph";
import { LoadError, Loading } from "#src/components/load-state";
import { Markdown } from "#src/components/markdown";
import { PageHeading } from "#src/components/page-heading";
import { RouteDoc, routeOf } from "#src/components/routes";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { RunStatusLabel, STATUS_TEXT } from "#src/components/status";
import { Time } from "#src/components/time";
import { type PageTab, PageTabs } from "#src/components/ui/page-tabs";
import { countOf, formatCount, shortId } from "#src/lib/format";
import {
  applicationLink,
  type EnvironmentPlace,
  fluxLink,
  runLink,
  runsLink,
  workflowLink,
} from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { cn } from "#src/lib/utils";
import { triggerText } from "#src/lib/workflow-rows";

/** The runs a workflow keeps that are not finished. */
const ACTIVE = ["pending", "running", "sleeping", "waiting", "paused"] as const;

/** The parts of the page of a workflow. */
export const WORKFLOW_TABS = ["overview", "documentation", "runs", "versions"] as const;
export type WorkflowTab = (typeof WORKFLOW_TABS)[number];

/** How many of its last runs the page lists. */
export const LAST_RUNS = 10;

/** A workflow and its application, linked: « ship-order (Expéditions) ». */
function RowLink({ row, place }: { row: FluxRow; place: EnvironmentPlace }) {
  return (
    <span>
      <Link
        {...workflowLink(place, row.slug)}
        className="hit-area font-mono text-[0.8rem] underline-offset-4 hover:underline"
      >
        {row.slug}
      </Link>{" "}
      <span className="text-muted-foreground">({row.application.name})</span>
    </span>
  );
}

/** Rows in a sentence: « a, b et c ». */
function rowsOf(rows: FluxRow[], place: EnvironmentPlace) {
  return rows.map((row, index) => (
    <span key={row.key}>
      {index > 0 && (index === rows.length - 1 ? " et " : ", ")}
      <RowLink row={row} place={place} />
    </span>
  ));
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

/**
 * A workflow of an environment: what it does, as its description and the others' say it (what
 * starts it, what it emits and who hears it, what it waits for), what it did lately, its versions,
 * its last runs. Its written documentation comes with the definition of the project.
 */
export function WorkflowView({
  project,
  environment,
  slug,
  place,
  tab = "overview",
  onTab,
}: {
  project: Project;
  environment: Environment;
  slug: string;
  place: EnvironmentPlace;
  /** The part shown: its overview, its documentation, its last runs or its versions. */
  tab?: WorkflowTab;
  onTab: (tab: WorkflowTab) => void;
}) {
  const health = useEnvironmentHealth(place);
  const up = !health.isError && health.data?.environment.state === "up";
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: { ...environmentQuery, enabled: up },
  });
  const graph = fluxGraph({
    applications: project.applications,
    environment,
    plan: plan.data,
    workflows: workflows.data,
    health: health.data,
  });
  const row = [...graph.rows.values()].find((candidate) => candidate.slug === slug);
  const read = workflows.data?.workflows.find((candidate) => candidate.slug === slug);
  const described = describedOf(plan.data, slug);
  const durable = row ? !row.inRequest : read !== undefined;
  // Called over HTTP: how to call its route, as the OpenAPI of its API says.
  const current = described?.versions.find((version) => version.version === described.version);
  const http =
    current?.trigger.type === "http" && current.trigger.method && current.trigger.path
      ? { method: current.trigger.method, path: current.trigger.path }
      : undefined;
  const deployment = row
    ? environment.deployments.find((item) => item.applicationId === row.application.id)
    : undefined;
  const routes = useReadApplicationRoutes(
    place.projectId,
    place.environmentId,
    row?.application.id ?? "",
    {
      query: { enabled: http !== undefined && row !== undefined, retry: false, staleTime: 60_000 },
    },
  );
  const route = http ? routeOf(routes.data?.routes, http.method, http.path) : undefined;
  const runs = useListEnvironmentRuns(
    place.projectId,
    place.environmentId,
    { workflow: slug, limit: LAST_RUNS },
    { query: { ...environmentQuery, enabled: up && durable } },
  );

  if (!row && !read) {
    if (plan.isPending || (up && workflows.isPending) || !health.data) {
      return <Loading>Lecture du workflow…</Loading>;
    }
    return (
      <>
        <PageHeading className="font-mono">{slug}</PageHeading>
        <p className="text-sm">
          Aucune API de {environment.name} ne décrit ce workflow, et la base ne le connaît pas.
        </p>
      </>
    );
  }

  const name = row?.name ?? read?.name ?? slug;
  const listened = row?.listens
    ? graph.events.find((event) => event.name === row.listens)
    : undefined;
  const late =
    health.data?.environment.state === "up"
      ? health.data.environment.overdue?.workflows?.find((item) => item.slug === slug)
      : undefined;
  const active = read
    ? ACTIVE.reduce((sum, status) => sum + (read.runs[status] ?? 0), 0)
    : undefined;

  const tabs: PageTab<WorkflowTab>[] = [
    {
      value: "overview",
      label: "Aperçu",
      content: (
        <>
          <section aria-labelledby="what-it-does" className="flex flex-col gap-2">
            <h2 id="what-it-does" className="text-base font-semibold">
              Ce qu'il fait
            </h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
              <Fact term="Lancé par">
                {row?.trigger ?? triggerText(currentTrigger(read))}
                {listened && listened.emitters.length > 0 && (
                  <>, émis par {rowsOf(listened.emitters, place)}</>
                )}
              </Fact>
              {row && row.emits.length > 0 && (
                <Fact term="Émet">
                  <ul className="flex flex-col gap-1">
                    {row.emits.map((emitted) => {
                      const event = graph.events.find((candidate) => candidate.name === emitted);
                      return (
                        <li key={emitted}>
                          <span className="font-mono">{emitted}</span>
                          {event && event.listeners.length > 0 && (
                            <>, qui lance {rowsOf(event.listeners, place)}</>
                          )}
                          {event && event.waiters.length > 0 && (
                            <>
                              {event.listeners.length > 0 ? " et débloque " : ", qui débloque "}
                              {rowsOf(event.waiters, place)}
                            </>
                          )}
                          {event && event.listeners.length === 0 && event.waiters.length === 0 && (
                            <span className="text-muted-foreground">, que rien n'écoute</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </Fact>
              )}
              {row && row.waits.length > 0 && (
                <Fact term="Attend">
                  <ul className="flex flex-col gap-1">
                    {row.waits.map((awaited) => {
                      const event = graph.events.find((candidate) => candidate.name === awaited);
                      return (
                        <li key={awaited}>
                          <span className="font-mono">{awaited}</span>
                          {event && event.emitters.length > 0 ? (
                            <>, émis par {rowsOf(event.emitters, place)}</>
                          ) : (
                            <span className="text-muted-foreground">
                              , qu'aucun workflow décrit n'émet
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </Fact>
              )}
            </dl>
            {row && (
              <p className="text-sm">
                <Link
                  {...fluxLink(place, { sel: row.key })}
                  className="hit-area underline underline-offset-4"
                >
                  Le voir dans le flux
                </Link>
              </p>
            )}
          </section>
          {durable && (
            <section aria-labelledby="activity" className="flex flex-col gap-2">
              <h2 id="activity" className="text-base font-semibold">
                Activité
              </h2>
              {!up ? (
                <p className="text-sm text-muted-foreground">
                  Aucune API ne répond dans {environment.name} : ses runs ne se lisent pas.
                </p>
              ) : workflows.isError && !workflows.data ? (
                <LoadError onRetry={workflows.refetch}>
                  Ses chiffres n'ont pas pu se lire.
                </LoadError>
              ) : !read ? (
                <Loading>Lecture de ses runs…</Loading>
              ) : (
                <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                  {read.recent && (
                    <>
                      <Fact term={`Lancés en ${read.recent.hours} h`}>
                        <span className="font-mono">{formatCount(read.recent.runs)}</span>
                      </Fact>
                      <Fact term={`Échoués en ${read.recent.hours} h`}>
                        {read.recent.failed > 0 ? (
                          <Link
                            {...runsLink(place, { workflow: slug, status: "failed" })}
                            className={cn("hit-area font-mono underline", STATUS_TEXT.failed)}
                          >
                            {formatCount(read.recent.failed)}
                          </Link>
                        ) : (
                          <span className="font-mono">0</span>
                        )}
                      </Fact>
                    </>
                  )}
                  <Fact term="Pas finis">
                    <span className="font-mono">{formatCount(active ?? 0)}</span>
                  </Fact>
                  {late && (
                    <Fact term="En retard">
                      <span className="text-status-waiting">
                        {countOf(late.runs, "run")}, le plus ancien devait reprendre{" "}
                        <Time value={late.oldest} />
                      </span>
                    </Fact>
                  )}
                  <Fact term="Dernier run">
                    <Time value={read.lastRunAt ?? null} />
                  </Fact>
                  <Fact term="Dernier échec">
                    <Time value={read.lastFailedAt ?? null} />
                  </Fact>
                </dl>
              )}
            </section>
          )}
        </>
      ),
    },
    {
      value: "documentation",
      label: "Documentation",
      content: (
        <section aria-labelledby="documentation" className="flex flex-col gap-3">
          <h2 id="documentation" className="sr-only">
            Documentation
          </h2>
          {described?.description ? (
            <Markdown source={described.description} />
          ) : (
            <p className="text-sm text-muted-foreground">
              Pas de documentation écrite : ajoutez une « description » à ce workflow dans la
              définition du projet.
            </p>
          )}
          {http &&
            (route && deployment ? (
              <RouteDoc
                route={route}
                base={deployment.url}
                place={place}
                described={!described?.description}
              />
            ) : routes.isPending && routes.fetchStatus !== "idle" ? (
              <Loading>Lecture de sa route…</Loading>
            ) : (
              <p className="text-sm text-muted-foreground">
                L'API ne documente pas la route {http.method} {http.path} : le mode d'emploi se lit
                dans son OpenAPI (/docs-json), que les projets générés servent.
              </p>
            ))}
        </section>
      ),
    },
  ];
  if (durable) {
    tabs.push({
      value: "runs",
      label: "Derniers runs",
      content: up ? (
        <section aria-labelledby="last-runs" className="flex flex-col gap-2">
          <div className="flex items-baseline justify-end gap-3">
            <h2 id="last-runs" className="sr-only">
              Derniers runs
            </h2>
            <Link
              {...runsLink(place, { workflow: slug })}
              className="hit-area text-sm underline underline-offset-4"
            >
              Tous ses runs
            </Link>
          </div>
          {runs.isError && !runs.data ? (
            <LoadError onRetry={runs.refetch}>Ses runs n'ont pas pu se lire.</LoadError>
          ) : !runs.data ? (
            <Loading>Lecture de ses runs…</Loading>
          ) : runs.data.runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucun run pour l'instant.</p>
          ) : (
            <ul className="flex flex-col divide-y rounded-xl border">
              {runs.data.runs.map((run) => (
                <li key={run.id}>
                  <Link
                    {...runLink({ ...place, runId: run.id })}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm hover:bg-row-hover pointer-coarse:min-h-11"
                  >
                    <RunStatusLabel status={run.status} className="min-w-36" />
                    <Time value={run.createdAt} />
                    <span className="font-mono text-xs text-muted-foreground">
                      v{run.version} · {shortId(run.id)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">
          Aucune API ne répond dans {environment.name} : ses runs ne se lisent pas.
        </p>
      ),
    });
  }
  tabs.push({
    value: "versions",
    label: "Versions",
    count: versionsOf(described, read).length,
    content: (
      <section aria-labelledby="versions" className="flex flex-col gap-2">
        <h2 id="versions" className="sr-only">
          Versions
        </h2>
        <Versions described={described} read={read} />
      </section>
    ),
  });
  // A tab it has not: its overview.
  const shown = tabs.some((item) => item.value === tab) ? tab : "overview";

  return (
    <>
      <div className="flex flex-col gap-1">
        <PageHeading className="font-mono">{slug}</PageHeading>
        {name !== slug && <p className="text-muted-foreground">{name}</p>}
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          {row && (
            <Link
              {...applicationLink(place, row.application.slug)}
              className="hit-area underline-offset-4 hover:underline"
            >
              {row.application.name}
            </Link>
          )}
          {described?.module && (
            <span className="font-mono text-xs text-muted-foreground">
              module {described.module}
            </span>
          )}
          <span className="text-muted-foreground">
            {durable ? "Durable : chaque lancement est un run" : "Dans la requête qui l'appelle"}
          </span>
          {(row?.disabled || read?.enabled === false) && (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Ban aria-hidden className="size-3.5" /> Désactivé
            </span>
          )}
          {late && (
            <span className="inline-flex items-center gap-1 text-status-waiting">
              <Hourglass aria-hidden className="size-3.5" /> En retard
            </span>
          )}
        </p>
      </div>
      <PageTabs label={`Parties de ${slug}`} value={shown} onChange={onTab} tabs={tabs} />
    </>
  );
}

/** The workflow as the first API that describes it does. */
function describedOf(plan: EnvironmentPlan | undefined, slug: string) {
  for (const application of plan?.applications ?? []) {
    const found = application.plan?.workflows.find((workflow) => workflow.slug === slug);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** The numbers of its versions, as its description and the database give them, newest first. */
function versionsOf(
  described: ReturnType<typeof describedOf>,
  read: AdminWorkflows["workflows"][number] | undefined,
) {
  return [
    ...new Set([
      ...(described?.versions.map((version) => version.version) ?? []),
      ...(read?.versions.map((version) => version.version) ?? []),
    ]),
  ].toSorted((a, b) => b - a);
}

function currentTrigger(read: AdminWorkflows["workflows"][number] | undefined) {
  return read?.versions.find((version) => version.version === read.currentVersion)?.trigger;
}

/** Its versions, the current one first: what started each, what each emitted and waited for. */
function Versions({
  described,
  read,
}: {
  described: ReturnType<typeof describedOf>;
  read: AdminWorkflows["workflows"][number] | undefined;
}) {
  const current = described?.version ?? read?.currentVersion;
  const numbers = versionsOf(described, read);
  return (
    // Wider than a phone: it scrolls, and the keyboard reaches it to scroll it.
    <div
      tabIndex={0}
      role="region"
      aria-label="Ses versions"
      className="overflow-x-auto rounded-xl border outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-scroll=""
    >
      <table className="w-full text-sm">
        <thead className="border-b text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Version</th>
            <th className="px-3 py-2 font-medium">Déclencheur</th>
            <th className="px-3 py-2 font-medium">Émet</th>
            <th className="px-3 py-2 font-medium">Attend</th>
            <th className="px-3 py-2 font-medium">Créée</th>
          </tr>
        </thead>
        <tbody>
          {numbers.map((number) => {
            const told = described?.versions.find((version) => version.version === number);
            const kept = read?.versions.find((version) => version.version === number);
            return (
              <tr key={number} className="border-b last:border-0">
                <td className="px-3 py-2 font-mono whitespace-nowrap">
                  v{number}
                  {number === current && (
                    <span className="ml-2 font-sans text-xs text-muted-foreground">courante</span>
                  )}
                </td>
                <td className="px-3 py-2">{triggerText(told?.trigger ?? kept?.trigger)}</td>
                <td className="px-3 py-2 font-mono text-xs">
                  {told ? told.emits.join(", ") || "—" : "—"}
                </td>
                <td className="px-3 py-2 font-mono text-xs">
                  {told ? told.waits.join(", ") || "—" : "—"}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <Time value={kept?.createdAt ?? null} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
