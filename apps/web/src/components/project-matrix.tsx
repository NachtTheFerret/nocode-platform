import { servesAdmin } from "@repo/schemas";
import { useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AppWindow, Layers, Server, Settings } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import {
  getReadEnvironmentHealthQueryOptions,
  getReadEnvironmentPlanQueryOptions,
} from "#src/api/generated/api";
import type {
  Application,
  Environment,
  EnvironmentHealth,
  EnvironmentPlan,
  Project,
} from "#src/api/generated/api.schemas";
import { FailureCount, overallOf } from "#src/components/environment-switch";
import { ProductionMark } from "#src/components/page-header";
import { lookOf, StateDisc } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { PLACE_ICON } from "#src/lib/appearance";
import { byGroup } from "#src/lib/application-groups";
import { awaitsTheTool, frameworkOf, useApplicationsRead } from "#src/lib/applications-read";
import { problemSaid } from "#src/lib/environment";
import { listOf } from "#src/lib/format";
import {
  applicationLink,
  environmentSettingsLink,
  overviewLink,
  placeOf,
  projectSettingsLink,
} from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";
import { PROBLEM_SHORT } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

export type Health = { data: EnvironmentHealth | undefined; failed: boolean };

/** The health of each environment of a project, read at the pace of the sidebar. */
export function useHealths(project: Project): Health[] {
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
  const parts = [
    ...(described.serves.root ? [i18n.t("projects:matrix.root")] : []),
    ...described.serves.modules,
  ];
  return {
    serves: parts.length === 0 ? i18n.t("projects:matrix.servesNothing") : listOf(parts),
    port: described.port,
  };
}

const deploymentOf = (environment: Environment, applicationId: string) =>
  environment.deployments.find((deployment) => deployment.applicationId === applicationId);

/**
 * The view of a project: its applications (rows, in the order declared) by its environments
 * (columns), each cell how that application does there; then the applications as the repository
 * has them. On a phone, one card per application.
 */
export function ProjectMatrix({ project }: { project: Project }) {
  const { t } = useTranslation(["projects", "common"]);
  const healths = useHealths(project);
  const plans = usePlans(project);
  const read = useApplicationsRead(project.id).data;
  // Those on their own, then each group under its name: in the table and in the cards.
  const groups = byGroup(project.applications);
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="matrix" className="flex flex-col gap-3">
        <h2 id="matrix" className="text-base font-semibold">
          {t("matrix.title")}
        </h2>
        {project.environments.length === 0 ? null : (
          <>
            {/* Relative: what is positioned in its cells (the words of a screen reader) scrolls
                with them, inside, rather than widening the page past its right edge. */}
            <div className="relative hidden min-w-0 overflow-x-auto overscroll-x-contain rounded-xl border @2xl/page:block">
              {/* The frame draws the bottom line: the last row draws none of its own. */}
              <table className="w-full border-separate border-spacing-0 text-sm [&>tbody:last-child>tr:last-child>*]:border-b-0">
                <thead>
                  <tr>
                    <th
                      scope="col"
                      className="sticky left-0 z-1 w-56 min-w-48 border-b bg-card px-3 py-2 text-left text-xs font-medium text-muted-foreground"
                    >
                      {t("matrix.application")}
                    </th>
                    {project.environments.map((environment, index) => (
                      <th
                        key={environment.id}
                        scope="col"
                        // On a touch screen, room above for the target of 44 px of its gear: the
                        // scroller of the table would cut it. Its width holds an address on one
                        // line: past a few environments, the table scrolls rather than squeezing.
                        className="min-w-64 border-b border-l bg-card px-3 py-2 text-left align-top font-normal pointer-coarse:pt-4"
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

      <section aria-labelledby="declared" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h2 id="declared" className="text-base font-semibold">
            {t("matrix.repositoryApplications")}
          </h2>
          <Link
            {...projectSettingsLink(project.slug, "applications")}
            className={cn("hit-area text-sm", sentenceLink)}
          >
            {t("matrix.edit")}
          </Link>
        </div>
        {/* It scrolls sideways on a phone, with nothing in it to focus: the keyboard scrolls it. */}
        <div
          tabIndex={0}
          role="region"
          aria-label={t("matrix.tableLabel")}
          className="min-w-0 overflow-x-auto rounded-xl border outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-scroll=""
        >
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  {t("common:fields.name")}
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  {t("common:fields.folder")}
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  {t("common:fields.type")}
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  {t("common:fields.group")}
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  {t("matrix.serves")}
                </th>
                <th scope="col" className="border-b px-3 py-2 font-medium">
                  {t("matrix.port")}
                </th>
              </tr>
            </thead>
            <tbody>
              {project.applications.map((application) => {
                const described = servesAdmin(application)
                  ? servesOf(plans, application.id)
                  : undefined;
                // Its folder may be there and no longer be one: the settings say why, so does this.
                const reason = read?.unrecognised.find(
                  (folder) => folder.folder === application.slug,
                )?.reason;
                return (
                  <tr key={application.id} className="[&+tr>*]:border-t">
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      {application.name}
                    </th>
                    <td className="px-3 py-2">
                      <span className="font-mono text-xs">apps/{application.slug}</span>
                      {application.upcoming ? (
                        <span className="block text-xs text-muted-foreground">
                          {t("common:application.upcoming")}
                        </span>
                      ) : (
                        application.missingSince !== null && (
                          <span className="block text-xs text-status-waiting">
                            {reason === undefined
                              ? t("common:application.noFolder")
                              : t("matrix.notRecognised", {
                                  reason: t(`applications.reasonInList.${reason}`),
                                })}
                          </span>
                        )
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {application.type === "web" ? "Web" : "API"}
                      {frameworkOf(read, application.id) !== undefined && (
                        <span className="block text-xs text-muted-foreground">
                          {frameworkOf(read, application.id)}
                        </span>
                      )}
                    </td>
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
          {read?.problem === "no_repository"
            ? t("common:application.noRepository")
            : t(read?.devBranch ? "matrix.readFromBoth" : "matrix.readFrom", {
                branch: read?.branch ?? t("common:defaultBranch"),
                dev: read?.devBranch,
              })}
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
  const { t } = useTranslation(["projects", "common"]);
  const place = placeOf(project, environment);
  const look = overallOf(health.data, health.failed);
  const EnvironmentIcon = environment.icon ? PLACE_ICON[environment.icon] : Layers;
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
          aria-label={t("matrix.settingsOf", { name: environment.name })}
          title={t("matrix.settingsOf", { name: environment.name })}
          className="hit-area ml-auto text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
        >
          <Settings aria-hidden />
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">
        {look.words}
        {down.length > 0 && down.length < (health.data?.applications.length ?? 0) && firstName
          ? ` · ${t("common:labelled", { label: firstName, text: PROBLEM_SHORT[first!.state as keyof typeof PROBLEM_SHORT].toLowerCase() })}`
          : ""}
      </p>
      <Link
        {...overviewLink(place)}
        aria-label={t("matrix.dashboardOf", { name: environment.name })}
        className={cn("hit-area self-start text-xs", textLink)}
      >
        {t("matrix.dashboard")}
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
  const { t } = useTranslation(["projects", "common"]);
  const place = placeOf(project, environment);
  const deployment = deploymentOf(environment, application.id);
  if (!deployment) {
    const awaited = awaitsTheTool(environment, application);
    return (
      <div className="flex flex-col gap-1 rounded-md border border-dashed p-2 text-xs text-muted-foreground">
        <span>{t("common:application.notDeployed")}</span>
        {awaited === undefined ? (
          <Link
            {...environmentSettingsLink(place)}
            hash={application.slug}
            className={cn("hit-area self-start", sentenceLink)}
            aria-label={t("matrix.addAddressOf", {
              application: application.name,
              environment: environment.name,
            })}
          >
            {/* Its visible words first in its name, as a voice control reads it. */}
            {t("matrix.addAddress")}
          </Link>
        ) : (
          <span>{awaited}</span>
        )}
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
          {look.short}{" "}
          <span className="sr-only">
            {t("matrix.where", { application: application.name, environment: environment.name })}
          </span>
        </Link>
      </span>
      <code className="font-mono text-xs wrap-anywhere text-muted-foreground">
        {deployment.url}
      </code>
      {/* A line kept for what it did, from the start: the cell keeps its height as it comes. */}
      <span className="min-h-4 text-xs text-muted-foreground">
        {state?.state === "refused" && !environment.deployedByTool ? (
          <Link
            {...environmentSettingsLink(place)}
            hash={application.slug}
            className={cn("hit-area", sentenceLink)}
          >
            <Trans
              t={t}
              i18nKey="matrix.replaceKey"
              values={{ application: application.name, environment: environment.name }}
              components={{ span: <span className="sr-only" /> }}
            />
          </Link>
        ) : state?.state === "up" ? (
          application.type === "web" ? (
            state.http && `HTTP ${state.http.status}`
          ) : figures?.recent ? (
            figures.recent.failed === 0 ? (
              t("matrix.noFailure", { hours: figures.recent.hours })
            ) : (
              <>
                {t("matrix.failures", {
                  count: figures.recent.failed,
                  hours: figures.recent.hours,
                })}
                {figures.lastFailedAt && (
                  <Trans
                    t={t}
                    i18nKey="matrix.lastFailure"
                    components={{ date: <Time value={figures.lastFailedAt} /> }}
                  />
                )}
              </>
            )
          ) : null
        ) : state ? (
          problemSaid(state.state, environment)
        ) : null}
      </span>
    </div>
  );
}
