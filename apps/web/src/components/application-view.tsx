import { Link } from "@tanstack/react-router";
import { AppWindow, ExternalLink, Server, Settings } from "lucide-react";

import {
  useListEnvironmentWorkflows,
  useReadApplicationRoutes,
  useReadEnvironmentPlan,
} from "#src/api/generated/api";
import type { Application, Environment, Project } from "#src/api/generated/api.schemas";
import { LogsTab } from "#src/components/app-logs";
import { PerformanceTab } from "#src/components/app-performance";
import { CopyButton } from "#src/components/copy-button";
import { LoadError, Loading, StaleNotice } from "#src/components/load-state";
import { PageHeading } from "#src/components/page-heading";
import { type Route, routeOf, RoutesSection } from "#src/components/routes";
import { lookOf, StateDisc, useEnvironmentHealth } from "#src/components/sidebar-place";
import { STATUS_TEXT } from "#src/components/status";
import { Time } from "#src/components/time";
import { buttonVariants } from "#src/components/ui/button";
import { PageTabs } from "#src/components/ui/page-tabs";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { DaysUnread, useWorkflowDays, WorkflowRows } from "#src/components/workflows-list";
import { filedBy } from "#src/lib/application-groups";
import { problemSaid, staleHealth, unverified, uncountedOf, upOf } from "#src/lib/environment";
import { countOf, formatCount, ofName } from "#src/lib/format";
import { type EnvironmentPlace, environmentSettingsLink, runsLink } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { cn } from "#src/lib/utils";
import { currentVersionOf, httpTriggerOf, workflowGroups } from "#src/lib/workflow-rows";

/** « la racine et orders »: what an API serves, as its description says. */
function servesText(serves: { root: boolean; modules: string[] }) {
  const parts = [...(serves.root ? ["la racine"] : []), ...serves.modules];
  return parts.length === 0 ? "rien encore" : parts.join(parts.length > 2 ? ", " : " et ");
}

/** A figure of the application, and where it leads when it leads somewhere. */
function Figure({
  label,
  value,
  tone,
  hint,
  link,
}: {
  label: string;
  value: string;
  tone?: string | undefined;
  hint?: React.ReactNode;
  link?: ReturnType<typeof runsLink> | undefined;
}) {
  const shown = (
    <span className={cn("font-mono text-2xl font-semibold tabular-nums", tone)}>{value}</span>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>
        {link ? (
          <Link {...link} className={cn("hit-area", textLink)}>
            {shown}
          </Link>
        ) : (
          shown
        )}
      </dd>
      <dd className="min-h-4 text-xs text-muted-foreground">{hint}</dd>
    </div>
  );
}

/** The parts of the page of an API. */
export const APPLICATION_TABS = ["overview", "workflows", "routes", "performance", "logs"] as const;
export type ApplicationTab = (typeof APPLICATION_TABS)[number];

/**
 * An application in an environment: how it answers, at which address, what it serves; for an API
 * what its workflows did and its workflows; for a web app the status of its page. Not deployed
 * there, where to give its address.
 */
export function ApplicationView({
  project,
  environment,
  application,
  place,
  tab = "overview",
  onTab,
}: {
  project: Project;
  environment: Environment;
  application: Application;
  place: EnvironmentPlace;
  /** The part of an API shown: its overview, its workflows, its routes, its measures or its log. */
  tab?: ApplicationTab;
  onTab: (tab: ApplicationTab) => void;
}) {
  const health = useEnvironmentHealth(place);
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: {
      ...environmentQuery,
      enabled: upOf(health) !== undefined && application.type === "api",
    },
  });
  // Its workflows by the hour, as on the Workflows page; a site runs none.
  const days = useWorkflowDays(place, application.type === "api" ? health.data : undefined);
  const deployment = environment.deployments.find(
    (candidate) => candidate.applicationId === application.id,
  );
  const mine = health.data?.applications.find((item) => item.applicationId === application.id);
  const look = lookOf(deployment !== undefined, mine, health.isError);
  const Icon = application.type === "web" ? AppWindow : Server;
  const described = plan.data?.applications.find(
    (item) => item.applicationId === application.id,
  )?.plan;
  const settings = { ...environmentSettingsLink(place), hash: application.slug };
  // Read once, for the count of its tab and for its tab.
  const routes = useReadApplicationRoutes(place.projectId, place.environmentId, application.id, {
    query: {
      enabled: deployment !== undefined && application.type === "api",
      retry: false,
      staleTime: 60_000,
    },
  });

  const head = (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <PageHeading>
          <span className="inline-flex items-center gap-2">
            <span aria-hidden className="relative flex shrink-0">
              <Icon className={cn("size-5", look.tone)} />
              <StateDisc disc={look.disc} />
            </span>
            {application.name}
          </span>
        </PageHeading>
        <span className="rounded border px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
          {application.slug}
        </span>
        <span className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground">
          {application.type === "web" ? "Web" : "API"}
        </span>
        <span className={cn("text-sm", look.tone)}>{look.short}</span>
      </div>
      {deployment && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span className="inline-flex min-w-0 items-center gap-1">
            <code className="min-w-0 font-mono text-xs wrap-anywhere">{deployment.url}</code>
            <CopyButton
              value={deployment.url}
              label={`Copier l'adresse ${ofName(application.name)}`}
            />
          </span>
          {application.type === "api" &&
            mine?.revision !== null &&
            mine?.revision !== undefined && (
              <span>API d'administration v1, révision {mine.revision}</span>
            )}
          {described && (
            <span>
              Sert {servesText(described.serves)} · port {described.port}
            </span>
          )}
          {application.type === "api" && (
            <a
              href={`${deployment.url}/docs`}
              target="_blank"
              rel="noreferrer"
              className={cn("hit-area inline-flex items-center gap-1", sentenceLink)}
            >
              Documentation <ExternalLink aria-hidden className="size-3.5" />
              <span className="sr-only"> (nouvel onglet)</span>
            </a>
          )}
        </div>
      )}
    </div>
  );

  if (!deployment) {
    return (
      <>
        {head}
        <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed p-4">
          <p>
            {application.name} n'est pas déployée dans {environment.name}.
          </p>
          <Link {...settings} className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Settings aria-hidden /> Ajouter son adresse
          </Link>
        </div>
      </>
    );
  }
  if (!health.data) {
    return (
      <>
        {head}
        {health.isError ? (
          <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
        ) : (
          <Loading>Vérification de l'application…</Loading>
        )}
      </>
    );
  }
  // The data first: a check that fails after it keeps what it found, said stale.
  const stale = (
    <StaleNotice query={health} why={unverified()}>
      {staleHealth()}
    </StaleNotice>
  );
  if (mine && mine.state !== "up") {
    return (
      <>
        {head}
        {stale}
        <LoadError
          onRetry={health.refetch}
          detail={mine.message}
          actions={
            environment.deployedByTool ? undefined : (
              <Link {...settings} className={buttonVariants({ variant: "ghost" })}>
                {mine.state === "refused"
                  ? `Remplacer la clé ${ofName(application.name)}`
                  : "Ouvrir les réglages"}
              </Link>
            )
          }
        >
          {problemSaid(mine.state, environment)}
        </LoadError>
      </>
    );
  }

  if (application.type === "web") {
    return (
      <>
        {head}
        {stale}
        <dl className="grid grid-cols-1 gap-3 @2xl/page:grid-cols-3">
          <Figure label="Réponse" value={mine?.http ? `HTTP ${mine.http.status}` : "—"} />
          <Figure label="Vérifiée" value="" hint={<Time value={health.data.checkedAt} />} />
        </dl>
      </>
    );
  }

  const figures = mine?.figures;
  const groups = workflowGroups({
    applications: project.applications,
    plan: plan.data,
    workflows: workflows.data,
    health: health.data,
  }).filter((group) => group.application?.id === application.id);
  // In the order the tables draw them: the root first, then each module.
  const rows = groups.flatMap((group) =>
    filedBy(group.rows, (row) => row.module).flatMap(({ items }) => items),
  );
  // A tile leads to the runs of a workflow only when the application has just one that runs apart.
  const durable = rows.filter((row) => !row.inRequest);
  const only = durable.length === 1 ? durable[0]!.slug : undefined;
  const failing = rows.filter((row) => (row.recent?.failed ?? 0) > 0);
  const workflowOf = (route: Route) =>
    described?.workflows.find((workflow) => {
      const http = httpTriggerOf(currentVersionOf(workflow));
      return http !== undefined && routeOf([route], http.method, http.path) !== undefined;
    })?.slug;
  const overview = (
    <>
      {figures ? (
        <dl className="grid grid-cols-2 gap-3 @2xl/page:grid-cols-4">
          <Figure
            label={`Lancés en ${figures.recent?.hours ?? 24} h`}
            value={figures.recent ? formatCount(figures.recent.runs) : "—"}
            link={only ? runsLink(place, { workflow: only }) : undefined}
          />
          <Figure
            label={`Échoués en ${figures.recent?.hours ?? 24} h`}
            value={figures.recent ? formatCount(figures.recent.failed) : "—"}
            tone={(figures.recent?.failed ?? 0) > 0 ? STATUS_TEXT.failed : undefined}
            hint={
              figures.lastFailedAt && (
                <>
                  dernier <Time value={figures.lastFailedAt} />
                </>
              )
            }
            link={only ? runsLink(place, { workflow: only, status: "failed" }) : undefined}
          />
          <Figure label="Runs actifs" value={formatCount(figures.active)} />
          <Figure
            label="En retard"
            value={figures.overdue === null ? "—" : formatCount(figures.overdue)}
            tone={(figures.overdue ?? 0) > 0 ? "text-status-waiting" : undefined}
          />
        </dl>
      ) : (
        <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
          {mine ? uncountedOf(mine, health.data) : "Ses runs ne se comptent pas à part."}
        </p>
      )}
      {failing.length > 0 && (
        <section aria-labelledby="failing" className="flex flex-col gap-2">
          <h2 id="failing" className="text-base font-semibold">
            Échecs
          </h2>
          <ul className="flex flex-col gap-1 text-sm">
            {failing.map((row) => (
              <li key={row.slug}>
                <Link
                  {...runsLink(place, { workflow: row.slug, status: "failed" })}
                  className={cn("hit-area inline-flex flex-wrap items-baseline gap-x-2", textLink)}
                >
                  <span className="font-mono">{row.slug}</span>
                  <span className={STATUS_TEXT.failed}>
                    {countOf(row.recent!.failed, "échec")} en {row.recent!.hours} h
                  </span>
                  {row.lastFailedAt && (
                    <span className="text-xs text-muted-foreground">
                      dernier <Time value={row.lastFailedAt} />
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
  const its = (
    <section aria-labelledby="its-workflows" className="flex flex-col gap-2">
      {/* The tab says it: the heading is for a screen reader, which lists them. */}
      <h2 id="its-workflows" className="sr-only">
        Workflows
      </h2>
      {workflows.isError && !workflows.data ? (
        <LoadError onRetry={workflows.refetch}>Les workflows n'ont pas pu se lire.</LoadError>
      ) : plan.isError && !plan.data ? (
        <LoadError onRetry={plan.refetch}>
          Les descriptions des API n'ont pas pu se lire : ses workflows ne se disent pas.
        </LoadError>
      ) : !workflows.data && health.isError ? (
        // Not read while the check fails: the check is what to try again.
        <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
      ) : !workflows.data || !plan.data ? (
        <Loading>Chargement des workflows…</Loading>
      ) : (
        <>
          <StaleNotice query={workflows}>
            Les workflows n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
          </StaleNotice>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {described
                ? "Elle ne décrit aucun workflow."
                : "Elle ne décrit pas ses workflows : mettez à jour le code de l'outil, dans les réglages du projet, pour les voir ici."}
            </p>
          ) : (
            <>
              <DaysUnread days={days} />
              <WorkflowRows
                groups={groups}
                place={place}
                days={days}
                editor={{ project: project.slug, branch: environment.branch ?? undefined }}
              />
            </>
          )}
        </>
      )}
    </section>
  );
  return (
    <>
      {head}
      {stale}
      <PageTabs
        label={`Parties ${ofName(application.name)}`}
        value={tab}
        onChange={onTab}
        tabs={[
          { value: "overview", label: "Aperçu", content: overview },
          {
            value: "workflows",
            label: "Workflows",
            count: workflows.data && plan.data ? rows.length : undefined,
            content: its,
          },
          {
            value: "routes",
            label: "Routes",
            // Those of the project: the system's are the same in every API.
            count: routes.data?.routes.filter((route) => !route.system).length,
            content: (
              <RoutesSection
                routes={routes}
                base={deployment.url}
                place={place}
                workflowOf={workflowOf}
              />
            ),
          },
          {
            value: "performance",
            label: "Performances",
            content: (
              <PerformanceTab
                place={place}
                name={application.name}
                applicationId={application.id}
                revision={mine?.revision ?? null}
              />
            ),
          },
          {
            value: "logs",
            label: "Journaux",
            content: (
              <LogsTab
                place={place}
                name={application.name}
                applicationId={application.id}
                revision={mine?.revision ?? null}
              />
            ),
          },
        ]}
      />
    </>
  );
}
