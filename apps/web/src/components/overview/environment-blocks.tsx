import { Link } from "@tanstack/react-router";
import { AppWindow, Server } from "lucide-react";
import type { ReactNode } from "react";

import { useListEnvironmentWorkflows, useReadEnvironmentPlan } from "#src/api/generated/api";
import type { Environment, EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { overallOf } from "#src/components/environment-switch";
import { fluxGraph } from "#src/components/flux/graph";
import type { UpState } from "#src/components/overview/tiles";
import { lookOf, StateDisc } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { isOutboxLate } from "#src/lib/engine";
import { countOf, formatCount, ofName } from "#src/lib/format";
import {
  applicationLink,
  databaseLink,
  type EnvironmentPlace,
  fluxLink,
  environmentSettingsLink,
  runsLink,
  workflowsLink,
} from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { PROBLEM } from "#src/lib/runs";
import { useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** « a et b », « a, b et 3 autres »: the names of a few, the count of the rest. */
export function namesOf(names: string[], shown = 2) {
  if (names.length <= shown) {
    return names.join(" et ");
  }
  const rest = names.length - shown;
  return `${names.slice(0, shown).join(", ")} et ${rest} ${rest > 1 ? "autres" : "autre"}`;
}

/** A cell of the band of the health: a label, a value, a line under it, and where it leads. */
function HealthCell({
  label,
  value,
  tone,
  children,
  link,
}: {
  label: string;
  value: ReactNode;
  tone?: string | undefined;
  children?: ReactNode;
  link?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("text-lg font-semibold", tone)}>{value}</dd>
      {/* A line kept from the start: the band keeps its height as the figures come. */}
      <dd className="min-h-4 text-xs text-muted-foreground">{children}</dd>
      {/* In a <dd>: a group of a list of definitions holds terms and definitions only. */}
      {link && <dd className="flex">{link}</dd>}
    </div>
  );
}

/**
 * How the environment is doing, in three cells: its applications, its failures and the workflows
 * that failed, what is late. With no API deployed, the applications alone: nothing is said of what
 * is not there.
 */
export function HealthBand({ ids, health }: { ids: EnvironmentPlace; health: EnvironmentHealth }) {
  const look = overallOf(health, false);
  const environment = health.environment;
  const up = environment.state === "up" ? environment : undefined;
  return (
    <section aria-labelledby="health" className="flex flex-col gap-3">
      <h2 id="health" className="text-base font-semibold">
        Santé
      </h2>
      <dl className="grid grid-cols-1 gap-3 @2xl/page:grid-cols-3">
        <HealthCell label="Applications" value={look.words} tone={look.tone}>
          dernière vérification <Time value={health.checkedAt} />
        </HealthCell>
        {environment.state !== "none" && (
          <>
            <FailuresCell ids={ids} up={up} />
            <WatchCell ids={ids} up={up} />
          </>
        )}
      </dl>
    </section>
  );
}

function FailuresCell({ ids, up }: { ids: EnvironmentPlace; up: UpState | undefined }) {
  const workflows = useListEnvironmentWorkflows(ids.projectId, ids.environmentId, {
    query: { ...environmentQuery, enabled: up !== undefined && (up.recent?.failed ?? 0) > 0 },
  });
  if (!up) {
    return (
      <HealthCell label="Échecs" value="—">
        Aucune API ne répond : les runs ne se lisent pas.
      </HealthCell>
    );
  }
  if (!up.recent) {
    return (
      <HealthCell label="Échecs" value={formatCount(up.runs.failed ?? 0)}>
        depuis le début : le projet ne compte pas les dernières heures
      </HealthCell>
    );
  }
  const failing = (workflows.data?.workflows ?? [])
    .filter((workflow) => (workflow.recent?.failed ?? 0) > 0)
    .map((workflow) => workflow.slug);
  return (
    <HealthCell
      label="Échecs"
      value={`${formatCount(up.recent.failed)} en ${up.recent.hours} h`}
      tone={up.recent.failed > 0 ? "text-status-failed" : undefined}
      link={
        up.recent.failed > 0 && (
          // Room between the lines when they wrap: two targets of 24 px at least.
          <span className="flex flex-wrap gap-x-3 gap-y-2">
            <Link
              {...workflowsLink(ids, { show: "failing" })}
              className="hit-area text-xs underline underline-offset-4"
            >
              Les workflows en échec
            </Link>
            <Link
              {...runsLink(ids, { status: "failed" })}
              className="hit-area text-xs underline underline-offset-4"
            >
              Tous les échecs
            </Link>
          </span>
        )
      }
    >
      {up.recent.failed === 0 ? (
        "aucun"
      ) : (
        <>
          {failing.length > 0 && <span className="font-mono">{namesOf(failing)}</span>}
          {up.lastFailedAt && (
            <>
              {failing.length > 0 && " · "}
              dernier <Time value={up.lastFailedAt} />
            </>
          )}
        </>
      )}
    </HealthCell>
  );
}

function WatchCell({ ids, up }: { ids: EnvironmentPlace; up: UpState | undefined }) {
  // The clock of the page: how long the oldest emission has waited, moving on with it.
  const now = useNow();
  if (!up) {
    return <HealthCell label="À surveiller" value="—" />;
  }
  const overdue = up.overdue;
  const outbox = up.outbox;
  if (overdue && overdue.runs > 0) {
    const first = overdue.workflows?.[0];
    return (
      <HealthCell
        label="À surveiller"
        value={`${countOf(overdue.runs, "run")} en retard`}
        tone="text-status-waiting"
        link={
          <Link
            {...workflowsLink(ids, { show: "late" })}
            className="hit-area self-start text-xs underline underline-offset-4"
          >
            Les workflows en retard
          </Link>
        }
      >
        {first ? (
          <>
            <span className="font-mono">{first.slug}</span> aurait dû reprendre{" "}
            <Time value={first.oldest} />
          </>
        ) : (
          overdue.oldest && (
            <>
              le plus ancien aurait dû reprendre <Time value={overdue.oldest} />
            </>
          )
        )}
      </HealthCell>
    );
  }
  // Late from the same wait as on the page of the database.
  if (isOutboxLate(outbox, now)) {
    return (
      <HealthCell
        label="À surveiller"
        value={`${countOf(outbox.pending, "événement")} en attente`}
        tone="text-status-waiting"
        link={
          <Link
            {...databaseLink(ids)}
            className="hit-area self-start text-xs underline underline-offset-4"
          >
            La base de données
          </Link>
        }
      >
        le plus ancien depuis <Time value={outbox.oldest} />
      </HealthCell>
    );
  }
  return (
    <HealthCell label="À surveiller" value="0">
      rien en retard
    </HealthCell>
  );
}

/** The runs of the environment by application: what each API's workflows did. */
export function RunsByApplication({
  project,
  health,
}: {
  project: Project;
  health: EnvironmentHealth;
}) {
  const apis = project.applications.filter((application) => application.type === "api");
  if (apis.length < 2) {
    return null;
  }
  return (
    <details className="group rounded-xl border bg-card">
      <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium pointer-coarse:min-h-11 pointer-coarse:py-3">
        Par application
      </summary>
      <div className="overflow-x-auto border-t">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th scope="col" className="px-4 py-2 font-medium">
                Application
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                Actifs
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                Lancés en 24 h
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                Échecs en 24 h
              </th>
            </tr>
          </thead>
          <tbody>
            {apis.map((application) => {
              const figures = health.applications.find(
                (item) => item.applicationId === application.id,
              )?.figures;
              return (
                <tr key={application.id} className="border-t">
                  <th scope="row" className="px-4 py-2 text-left font-normal">
                    {application.name}
                  </th>
                  <td className="px-4 py-2 text-right font-mono tabular-nums">
                    {figures ? formatCount(figures.active) : "—"}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums">
                    {figures?.recent ? formatCount(figures.recent.runs) : "—"}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums">
                    {figures?.recent ? formatCount(figures.recent.failed) : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/**
 * Each application in the environment, in the order declared: how it answers, its address, and
 * for an API what its workflows did; for a web app the status of its page.
 */
export function ApplicationCards({
  project,
  ids,
  environmentName,
  health,
}: {
  project: Project;
  ids: EnvironmentPlace;
  environmentName: string;
  health: EnvironmentHealth;
}) {
  const environment = project.environments.find((candidate) => candidate.id === ids.environmentId);
  return (
    <section
      id="applications"
      aria-labelledby="applications-title"
      className="flex scroll-mt-[calc(var(--header-h)+1rem)] flex-col gap-3"
    >
      <h2 id="applications-title" className="text-base font-semibold">
        Applications
      </h2>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3">
        {project.applications.map((application) => {
          const deployment = environment?.deployments.find(
            (candidate) => candidate.applicationId === application.id,
          );
          const state = health.applications.find((item) => item.applicationId === application.id);
          const look = lookOf(deployment !== undefined, state, false);
          const Icon = application.type === "web" ? AppWindow : Server;
          return (
            <li
              key={application.id}
              className={cn(
                "flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4",
                !deployment && "border-dashed bg-transparent",
              )}
            >
              <div className="flex items-center gap-2">
                <span aria-hidden className="relative flex shrink-0">
                  <Icon className={cn("size-4", look.tone)} />
                  <StateDisc disc={look.disc} />
                </span>
                {/* Cut in its own box, not in the heading's: the target of its link stays whole. */}
                <h3 className="flex min-w-0 font-medium" title={application.name}>
                  <Link
                    {...applicationLink(ids, application.slug)}
                    className="hit-area flex min-w-0 underline-offset-4 hover:underline"
                  >
                    <span className="truncate">{application.name}</span>
                  </Link>
                </h3>
                <span className="font-mono text-xs text-muted-foreground">{application.slug}</span>
              </div>
              {!deployment ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    Non déployée dans {environmentName}.
                  </p>
                  <Link
                    {...environmentSettingsLink(ids)}
                    hash={application.slug}
                    className="hit-area self-start text-sm underline underline-offset-4"
                  >
                    Ajouter son adresse
                  </Link>
                </>
              ) : (
                <>
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className={look.tone}>{look.short}</span>
                    <code className="min-w-0 font-mono text-xs wrap-anywhere text-muted-foreground">
                      {deployment.url}
                    </code>
                  </p>
                  {state && state.state !== "up" ? (
                    <div className="flex flex-col gap-1 text-sm">
                      <p className="text-muted-foreground">
                        {PROBLEM[state.state]}
                        {state.message && (
                          <span className="block text-xs wrap-anywhere">{state.message}</span>
                        )}
                      </p>
                      {state.state === "refused" && (
                        <Link
                          {...environmentSettingsLink(ids)}
                          hash={application.slug}
                          className="hit-area self-start underline underline-offset-4"
                        >
                          Remplacer la clé {ofName(application.name)}
                        </Link>
                      )}
                    </div>
                  ) : application.type === "web" ? (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                      <dt className="text-muted-foreground">Réponse</dt>
                      <dd>{state?.http ? `HTTP ${state.http.status}` : "—"}</dd>
                      <dt className="text-muted-foreground">Vérifiée</dt>
                      <dd>
                        <Time value={health.checkedAt} />
                      </dd>
                    </dl>
                  ) : state?.state === "up" && state.figures === null ? (
                    <p className="text-sm text-muted-foreground">
                      Ses runs ne se comptent pas à part : elle ne décrit pas ses workflows.
                      Régénérez le projet pour la révision 2 de l'API d'administration.
                    </p>
                  ) : (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                      <dt className="text-muted-foreground">Lancés 24 h</dt>
                      <dd className="font-mono tabular-nums">
                        {state?.figures?.recent ? formatCount(state.figures.recent.runs) : "—"}
                      </dd>
                      <dt className="text-muted-foreground">Échecs 24 h</dt>
                      <dd>
                        <span
                          className={cn(
                            "font-mono tabular-nums",
                            (state?.figures?.recent?.failed ?? 0) > 0 && "text-status-failed",
                          )}
                        >
                          {state?.figures?.recent ? formatCount(state.figures.recent.failed) : "—"}
                        </span>
                        {state?.figures?.lastFailedAt && (
                          <span className="text-xs text-muted-foreground">
                            {" "}
                            dernier <Time value={state.figures.lastFailedAt} />
                          </span>
                        )}
                      </dd>
                      <dt className="text-muted-foreground">Runs actifs</dt>
                      <dd className="font-mono tabular-nums">
                        {state?.figures ? formatCount(state.figures.active) : "—"}
                      </dd>
                    </dl>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * What the Flux will draw, counted from its own graph: the APIs deployed here that describe
 * themselves, their workflows, the events between them (a declared event nothing uses is not
 * drawn, nor counted); what comes later.
 */
export function FluxAndResources({
  ids,
  project,
  environment,
}: {
  ids: EnvironmentPlace;
  project: Project;
  environment: Environment;
}) {
  const plan = useReadEnvironmentPlan(ids.projectId, ids.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const graph = fluxGraph({
    applications: project.applications,
    environment,
    plan: plan.data,
    workflows: undefined,
    health: undefined,
  });
  const described = graph.boxes.filter((box) => box.kind === "api" && box.described).length;
  return (
    <div className="grid grid-cols-1 gap-3 @2xl/page:grid-cols-2">
      <section aria-labelledby="flux" className="flex flex-col gap-1 rounded-xl border bg-card p-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="flux" className="text-base font-semibold">
            Flux
          </h2>
          <Link {...fluxLink(ids)} className="hit-area text-sm underline underline-offset-4">
            Ouvrir le flux
          </Link>
        </div>
        <p className="min-h-5 text-sm text-muted-foreground">
          {plan.data === undefined
            ? plan.isError
              ? "Les descriptions des API n'ont pas pu se lire."
              : "Lecture des descriptions…"
            : described === 0
              ? "Aucune API ne se décrit encore : régénérez le projet pour sa révision 2."
              : `${countOf(described, "application décrite", "applications décrites")} · ${countOf(graph.rows.size, "workflow")} · ${countOf(graph.events.length, "événement")}`}
        </p>
      </section>
      <section
        aria-labelledby="resources"
        className="flex flex-col gap-1 rounded-xl border border-dashed p-4"
      >
        <div className="flex items-center gap-2">
          <h2 id="resources" className="text-base font-semibold">
            Ressources
          </h2>
          <span className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground">
            À venir
          </span>
        </div>
        <p className="text-sm text-muted-foreground">
          Mémoire, processeur, réseau et journaux de chaque application.
        </p>
      </section>
    </div>
  );
}
