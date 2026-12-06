import { useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AppWindow, CircleX, Layers, Server, Settings } from "lucide-react";

import {
  getReadEnvironmentHealthQueryOptions,
  getReadEnvironmentPlanQueryOptions,
  useListEnvironmentRuns,
} from "#src/api/generated/api";
import type {
  Application,
  Environment,
  EnvironmentHealth,
  EnvironmentPlan,
  Project,
} from "#src/api/generated/api.schemas";
import { FailureCount, overallOf } from "#src/components/environment-switch";
import { StaleNotice } from "#src/components/load-state";
import { ProductionMark } from "#src/components/page-header";
import { lookOf, StateDisc } from "#src/components/sidebar-place";
import { RunStatusIcon } from "#src/components/status";
import { Time } from "#src/components/time";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { PLACE_ICON } from "#src/lib/appearance";
import { byGroup } from "#src/lib/application-groups";
import { UNVERIFIED } from "#src/lib/environment";
import { countOf, ofName } from "#src/lib/format";
import {
  applicationLink,
  environmentSettingsLink,
  overviewLink,
  placeOf,
  projectSettingsLink,
  runLink,
} from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";
import { PROBLEM, PROBLEM_SHORT } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

type Health = { data: EnvironmentHealth | undefined; failed: boolean };

/** The health of each environment of a project, read at the pace of the sidebar. */
function useHealths(project: Project): Health[] {
  return useQueries({
    queries: project.environments.map((environment) =>
      getReadEnvironmentHealthQueryOptions(project.id, environment.id, {
        query: { retry: false, refetchInterval: POLL_MS.environment },
      }),
    ),
    combine: (results) => results.map((result) => ({ data: result.data, failed: result.isError })),
  });
}

/** What each environment described of its APIs, live or kept. */
function usePlans(project: Project) {
  return useQueries({
    queries: project.environments.map((environment) =>
      getReadEnvironmentPlanQueryOptions(project.id, environment.id, {
        query: { retry: false, staleTime: 60_000 },
      }),
    ),
    combine: (results) => results.map((result) => result.data),
  });
}

/** « la racine et orders », what an API serves, from the latest description among environments. */
function servesOf(plans: (EnvironmentPlan | undefined)[], applicationId: string) {
  const described = plans
    .flatMap((plan) => plan?.applications ?? [])
    .filter((item) => item.applicationId === applicationId && item.plan !== null)
    .toSorted((a, b) => (b.readAt ?? "").localeCompare(a.readAt ?? ""))[0]?.plan;
  if (!described) {
    return undefined;
  }
  const parts = [...(described.serves.root ? ["la racine"] : []), ...described.serves.modules];
  return {
    serves: parts.length === 0 ? "rien encore" : parts.join(parts.length > 2 ? ", " : " et "),
    port: described.port,
  };
}

const deploymentOf = (environment: Environment, applicationId: string) =>
  environment.deployments.find((deployment) => deployment.applicationId === applicationId);

/**
 * The view of a project: its applications (rows, in the order declared) by its environments
 * (columns), each cell how that application does there; then the last failures of each
 * environment, and the applications as declared. On a phone, one card per application.
 */
export function ProjectMatrix({ project }: { project: Project }) {
  const healths = useHealths(project);
  const plans = usePlans(project);
  // Those on their own, then each group under its name: in the table and in the cards.
  const groups = byGroup(project.applications);
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="matrix" className="flex flex-col gap-3">
        <h2 id="matrix" className="text-base font-semibold">
          Applications et environnements
        </h2>
        {project.environments.length === 0 ? null : (
          <>
            <div className="hidden min-w-0 overflow-x-auto overscroll-x-contain rounded-xl border @2xl/page:block">
              <table className="w-full border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th
                      scope="col"
                      className="sticky left-0 z-1 w-56 min-w-48 border-b bg-card px-3 py-2 text-left text-xs font-medium text-muted-foreground"
                    >
                      Application
                    </th>
                    {project.environments.map((environment, index) => (
                      <th
                        key={environment.id}
                        scope="col"
                        // On a touch screen, room above for the target of 44 px of its gear: the
                        // scroller of the table would cut it.
                        className="min-w-56 border-b border-l bg-card px-3 py-2 text-left align-top font-normal pointer-coarse:pt-4"
                      >
                        <EnvironmentHead
                          project={project}
                          environment={environment}
                          health={healths[index]!}
                        />
                      </th>
                    ))}
                  </tr>
                </thead>
                {/* Each group under a row of its name. */}
                {groups.map(({ group, applications }) => (
                  <tbody key={group ?? ""}>
                    {group !== null && (
                      <tr>
                        <th
                          scope="colgroup"
                          colSpan={project.environments.length + 1}
                          className="border-b bg-muted/40 px-3 py-1.5 text-left text-xs font-medium text-muted-foreground"
                        >
                          {group}
                        </th>
                      </tr>
                    )}
                    {applications.map((application) => (
                      <tr key={application.id}>
                        <th
                          scope="row"
                          className="sticky left-0 z-1 border-b bg-card px-3 py-3 text-left align-top font-normal"
                        >
                          <ApplicationHead application={application} />
                        </th>
                        {project.environments.map((environment, index) => (
                          <td
                            key={environment.id}
                            className="border-b border-l px-3 py-3 align-top"
                          >
                            <Cell
                              project={project}
                              environment={environment}
                              application={application}
                              health={healths[index]!}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
            {/* A phone: one card per application, one line per environment. */}
            <ul className="flex flex-col gap-3 @2xl/page:hidden">
              {groups.flatMap(({ group, applications }) => [
                ...(group === null
                  ? []
                  : [
                      <li
                        key={`group:${group}`}
                        aria-hidden
                        className="-mb-1 px-1 text-xs font-medium text-muted-foreground"
                      >
                        {group}
                      </li>,
                    ]),
                ...applications.map((application) => (
                  <li
                    key={application.id}
                    className="flex flex-col gap-3 rounded-xl border bg-card p-3"
                  >
                    <ApplicationHead application={application} />
                    <ul className="flex flex-col divide-y">
                      {project.environments.map((environment, index) => (
                        <li
                          key={environment.id}
                          className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0"
                        >
                          <span className="text-xs font-medium text-muted-foreground">
                            {environment.name}
                          </span>
                          <Cell
                            project={project}
                            environment={environment}
                            application={application}
                            health={healths[index]!}
                          />
                        </li>
                      ))}
                    </ul>
                  </li>
                )),
              ])}
            </ul>
          </>
        )}
      </section>

      {project.environments.length > 0 && (
        <section aria-labelledby="failures" className="flex flex-col gap-3">
          <h2 id="failures" className="text-base font-semibold">
            Derniers échecs
          </h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] items-start gap-3">
            {project.environments.map((environment, index) => (
              <EnvironmentFailures
                key={environment.id}
                project={project}
                environment={environment}
                health={healths[index]!}
              />
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="declared" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h2 id="declared" className="text-base font-semibold">
            Applications déclarées
          </h2>
          <Link
            {...projectSettingsLink(project.slug, "applications")}
            className={cn("hit-area text-sm", sentenceLink)}
          >
            Modifier les applications
          </Link>
        </div>
        <div className="min-w-0 overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  Nom
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  Id
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  Type
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  Groupe
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  Sert
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  Port
                </th>
              </tr>
            </thead>
            <tbody>
              {project.applications.map((application) => {
                const described =
                  application.type === "api" ? servesOf(plans, application.id) : undefined;
                return (
                  <tr key={application.id} className="[&+tr>*]:border-t">
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      {application.name}
                    </th>
                    <td className="px-3 py-2 font-mono text-xs">{application.slug}</td>
                    <td className="px-3 py-2">{application.type === "web" ? "Web" : "API"}</td>
                    <td className="px-3 py-2">{application.group ?? "—"}</td>
                    <td className="px-3 py-2">{described?.serves ?? "—"}</td>
                    <td className="px-3 py-2 font-mono text-xs">{described?.port ?? "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-sm text-muted-foreground">
          Déclarées à la main pour l'instant ; plus tard, lues dans la définition du projet.
        </p>
      </section>
    </div>
  );
}

function ApplicationHead({ application }: { application: Application }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium">{application.name}</span>
      <span className="font-mono text-xs text-muted-foreground">
        {application.slug} · {application.type === "web" ? "Web" : "API"}
      </span>
    </div>
  );
}

function EnvironmentHead({
  project,
  environment,
  health,
}: {
  project: Project;
  environment: Environment;
  health: Health;
}) {
  const place = placeOf(project, environment);
  const look = overallOf(health.data, health.failed);
  const EnvironmentIcon = environment.icon ? PLACE_ICON[environment.icon].icon : Layers;
  const recent =
    !health.failed && health.data?.environment.state === "up"
      ? health.data.environment.recent
      : null;
  const down = health.failed
    ? []
    : (health.data?.applications.filter((application) => application.state !== "up") ?? []);
  const first = down[0];
  const firstName = first
    ? project.applications.find((application) => application.id === first.applicationId)?.name
    : undefined;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span aria-hidden className="relative flex shrink-0">
          <EnvironmentIcon className={cn("size-3.5", look.tone)} />
          <StateDisc disc={look.disc} className="-right-0.5 -bottom-0.5 size-2" />
        </span>
        <span className="font-medium">{environment.name}</span>
        <ProductionMark name={environment.name} />
        {recent && recent.failed > 0 && (
          <FailureCount failed={recent.failed} hours={recent.hours} />
        )}
        <Link
          {...environmentSettingsLink(place)}
          aria-label={`Réglages de ${environment.name}`}
          title={`Réglages de ${environment.name}`}
          className="hit-area ml-auto text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
        >
          <Settings aria-hidden />
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">
        {look.words}
        {down.length > 0 && down.length < (health.data?.applications.length ?? 0) && firstName
          ? ` · ${firstName} : ${PROBLEM_SHORT[first!.state as keyof typeof PROBLEM_SHORT].toLowerCase()}`
          : ""}
      </p>
      <Link
        {...overviewLink(place)}
        aria-label={`Tableau de bord de ${environment.name}`}
        className={cn("hit-area self-start text-xs", textLink)}
      >
        Tableau de bord ›
      </Link>
    </div>
  );
}

function Cell({
  project,
  environment,
  application,
  health,
}: {
  project: Project;
  environment: Environment;
  application: Application;
  health: Health;
}) {
  const place = placeOf(project, environment);
  const deployment = deploymentOf(environment, application.id);
  if (!deployment) {
    return (
      <div className="flex flex-col gap-1 rounded-md border border-dashed p-2 text-xs text-muted-foreground">
        <span>Non déployée</span>
        <Link
          {...environmentSettingsLink(place)}
          hash={application.slug}
          className={cn("hit-area self-start", sentenceLink)}
          aria-label={`Ajouter l'adresse de ${application.name} dans ${environment.name}`}
        >
          Ajouter son adresse
        </Link>
      </div>
    );
  }
  const state = health.failed
    ? undefined
    : health.data?.applications.find((item) => item.applicationId === application.id);
  const look = lookOf(true, state, health.failed);
  const Icon = application.type === "web" ? AppWindow : Server;
  const figures = state?.figures;
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-center gap-2" title={state?.message}>
        <span aria-hidden className="relative flex shrink-0">
          <Icon className={cn("size-4", look.tone)} />
          <StateDisc disc={look.disc} />
        </span>
        <Link
          {...applicationLink(place, application.slug)}
          className={cn("hit-area font-medium underline-offset-4 hover:underline", look.tone)}
        >
          {/* Its visible word first in its name, as a voice control reads it. */}
          {look.short}
          <span className="sr-only">
            {" "}
            : {application.name} dans {environment.name}
          </span>
        </Link>
      </span>
      <code className="font-mono text-xs wrap-anywhere text-muted-foreground">
        {deployment.url}
      </code>
      {/* A line kept for what it did, from the start: the cell keeps its height as it comes. */}
      <span className="min-h-4 text-xs text-muted-foreground">
        {state?.state === "refused" ? (
          <Link
            {...environmentSettingsLink(place)}
            hash={application.slug}
            className={cn("hit-area", sentenceLink)}
          >
            Remplacer la clé
            <span className="sr-only">
              {" "}
              {ofName(application.name)} dans {environment.name}
            </span>
          </Link>
        ) : state?.state === "up" ? (
          application.type === "web" ? (
            state.http && `HTTP ${state.http.status}`
          ) : figures?.recent ? (
            figures.recent.failed === 0 ? (
              `aucun échec en ${figures.recent.hours} h`
            ) : (
              <>
                {countOf(figures.recent.failed, "échec")} en {figures.recent.hours} h
                {figures.lastFailedAt && (
                  <>
                    , dernier <Time value={figures.lastFailedAt} />
                  </>
                )}
              </>
            )
          ) : null
        ) : state ? (
          PROBLEM[state.state]
        ) : null}
      </span>
    </div>
  );
}

function EnvironmentFailures({
  project,
  environment,
  health,
}: {
  project: Project;
  environment: Environment;
  health: Health;
}) {
  const place = placeOf(project, environment);
  const up = !health.failed && health.data?.environment.state === "up";
  const runs = useListEnvironmentRuns(
    project.id,
    environment.id,
    { status: "failed", limit: 5 },
    { query: { enabled: up, retry: false, refetchInterval: POLL_MS.environment } },
  );
  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-card p-3">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <CircleX aria-hidden className="size-4 text-muted-foreground" />
        {environment.name}
      </h3>
      {/* The room of five failures from the start, whatever comes: the page does not move as each
          environment answers. */}
      <div className="min-h-40 pointer-coarse:min-h-[13.75rem]">
        {health.failed ? (
          // The check itself failed: what it found before no longer holds.
          <p className="text-sm text-muted-foreground">{UNVERIFIED}.</p>
        ) : !up ? (
          <p className="text-sm text-muted-foreground">
            {health.data === undefined
              ? "Vérification…"
              : health.data.environment.state === "none"
                ? "Aucune API déployée : pas de runs."
                : `${environment.name} n'a pas pu être lu : aucune application ne répond.`}
          </p>
        ) : runs.data ? (
          // The data first: a later read that fails keeps the list, and says so.
          <div className="flex flex-col gap-2">
            <StaleNotice query={runs}>
              Les échecs n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
            </StaleNotice>
            {runs.data.runs.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aucun run échoué.</p>
            ) : (
              <ul className="flex flex-col">
                {runs.data.runs.map((run) => (
                  <li key={run.id}>
                    <Link
                      {...runLink({ ...place, runId: run.id })}
                      className="flex flex-wrap items-center gap-x-2 rounded px-1 py-1.5 text-sm hover:bg-row-hover pointer-coarse:min-h-11"
                    >
                      <RunStatusIcon status={run.status} />
                      <span className="min-w-0 font-mono text-[0.8rem] wrap-anywhere">
                        {run.workflow}
                      </span>
                      <span className="ml-auto text-xs text-muted-foreground">
                        <Time value={run.finishedAt ?? run.createdAt} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : runs.isError ? (
          <p className="text-sm text-muted-foreground">Les échecs n'ont pas pu se lire.</p>
        ) : (
          <p className="text-sm text-muted-foreground">Chargement des échecs…</p>
        )}
      </div>
    </div>
  );
}
