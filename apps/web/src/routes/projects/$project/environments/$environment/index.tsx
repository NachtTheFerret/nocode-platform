import type { EnvironmentProblem } from "@repo/schemas";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Settings } from "lucide-react";
import { useTranslation, Trans } from "react-i18next";

import { DevDeployment } from "#src/components/dev-deployment";
import { usePlace } from "#src/components/environment-state";
import { LoadError, Loading, MissingEnvironment, StaleNotice } from "#src/components/load-state";
import { LocalLink, useLocalKey } from "#src/components/local-link";
import { PromotionCard } from "#src/components/merge-requests";
import {
  ApplicationCards,
  HealthBand,
  RunsByApplication,
} from "#src/components/overview/environment-blocks";
import { RecentFailures } from "#src/components/overview/recent-failures";
import { RunCharts, STATS_REVISION } from "#src/components/overview/run-charts";
import { Tiles } from "#src/components/overview/tiles";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, HeaderAction, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { buttonVariants } from "#src/components/ui/button";
import { sentenceLink } from "#src/components/ui/text-link";
import { lacksKey, lastUpOf, problemSaid, staleHealth, unverified } from "#src/lib/environment";
import { environmentSettingsLink, type EnvironmentPlace, runsLink } from "#src/lib/links";
import { lastLocalHealth } from "#src/lib/local/relay";
import { cn } from "#src/lib/utils";

// In `$environment/index.tsx` and not `$environment.tsx`: a route file whose name starts with
// `$` reloads the page of a browser test as it renders.
export const Route = createFileRoute("/projects/$project/environments/$environment/")({
  component: EnvironmentPage,
});

function EnvironmentPage() {
  const { t } = useTranslation(["dashboard", "common"]);
  const params = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const health = useEnvironmentHealth(place);
  // Its ids once the list of the projects names them: the address gives the identifiers.
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  // Local (ADR 0020): read by this browser, once it has the key.
  const key = useLocalKey(ids.projectId, ids.environmentId);
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: t("common:nav.dashboard") },
  );

  if (!project || !environment || !place) {
    const title = missing ? t("common:missing.environment") : t("common:words.environment");
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <MissingEnvironment query={projects} heading={title} />
      </>
    );
  }

  const local = environment.readByBrowser;
  // Local not started: nothing answers on this machine. Its last values, greyed.
  const asleep =
    local &&
    health.data?.environment.state !== "up" &&
    health.data?.applications.every((application) => application.state === "unreachable") === true;
  const last = asleep ? lastLocalHealth(place.environmentId) : null;
  // Until this browser has the key, the card that links Local says it all; asleep, the card too,
  // when nothing was ever read.
  const hidden = (local && key === null) || (asleep && last === null);
  const data = last ?? health.data;
  // From the last check that answered: one that fails after it keeps the page, said stale.
  const up = lastUpOf(data);
  // Every API that answered nothing: what the first one says, and the key or address to mend.
  const unread =
    !asleep && data?.environment.state === "unread" ? data.environment.message : undefined;
  const first =
    unread === undefined
      ? undefined
      : data?.applications.find((application) => application.state !== "up");
  // Where a refused key or a wrong address is mended; not Dev's, which are the tool's.
  const toSettings = environment.deployedByTool ? undefined : (
    <Link {...environmentSettingsLink(ids)} className={buttonVariants({ variant: "ghost" })}>
      {t("page.openSettings")}
    </Link>
  );
  return (
    <>
      <PageTitle parts={[t("common:nav.dashboard"), environment.name, project.name]} />
      <PageHeader
        crumbs={crumbs}
        environment={environment}
        actions={
          <HeaderAction
            icon={<Settings aria-hidden />}
            label={t("common:nav.settings")}
            link={environmentSettingsLink(ids)}
          />
        }
      />
      <PageBody className="gap-6">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <PageHeading>{t("common:nav.dashboard")}</PageHeading>
          {data && !hidden && (
            <span className="text-xs text-muted-foreground">
              <Trans
                t={t}
                i18nKey="page.read"
                components={{ when: <Time value={data.checkedAt} /> }}
              />
            </span>
          )}
        </div>

        {/* Staging and Production: what brings the branch before into theirs (ADR 0029). */}
        <PromotionCard project={project} environment={environment} />

        {/* Dev: what the executor runs, read apart from its health, which says nothing when
            Dev does not answer, and its deploy says why. */}
        {environment.deployedByTool && (
          <DevDeployment
            projectId={place.projectId}
            projectSlug={project.slug}
            environmentId={place.environmentId}
          />
        )}

        {local && (
          <LocalLink
            projectId={place.projectId}
            projectSlug={project.slug}
            environmentId={place.environmentId}
            branch={environment.branch}
            applications={environment.deployments.flatMap((deployment) => {
              const application = project.applications.find(
                (candidate) => candidate.id === deployment.applicationId,
              );
              return application ? [{ name: application.name, url: deployment.url }] : [];
            })}
            unreachable={asleep}
            checkedAt={health.data?.checkedAt}
            onRetry={() => void health.refetch()}
          />
        )}

        {hidden ? null : !data ? (
          health.isError ? (
            <LoadError onRetry={health.refetch} actions={toSettings}>
              {!lacksKey(project, environment)
                ? `${unverified()}.`
                : environment.deployedByTool
                  ? t("page.keyLost", { environment: environment.name })
                  : t("page.keyMissing", { environment: environment.name })}
            </LoadError>
          ) : (
            <Loading>{t("common:checkingEnvironment")}</Loading>
          )
        ) : (
          <div
            className={asleep ? "flex flex-col gap-6 opacity-50 grayscale" : "contents"}
            inert={asleep}
            aria-label={asleep ? t("page.lastLocalValues") : undefined}
            role={asleep ? "group" : undefined}
          >
            {/* Asleep, Local says already that these are its last values. */}
            {!asleep && (
              <StaleNotice query={health} why={unverified()}>
                {staleHealth()}
              </StaleNotice>
            )}
            {asleep && (
              <p className="text-sm text-muted-foreground">
                <Trans
                  t={t}
                  i18nKey="page.lastValues"
                  components={{ when: <Time value={last!.checkedAt} /> }}
                />
              </p>
            )}
            {unread !== undefined && (
              <LoadError
                onRetry={health.refetch}
                detail={first?.message ?? unread}
                actions={toSettings}
              >
                {/* No API down: they answer, their runs do not read. */}
                {first
                  ? problemSaid(first.state as EnvironmentProblem, environment)
                  : t("page.runsUnread")}
              </LoadError>
            )}
            <HealthBand ids={ids} health={data} />
            {up && (
              <section aria-labelledby="runs" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <h2 id="runs" className="text-base font-semibold">
                      {t("common:nav.runs")}
                    </h2>
                    <p className="text-sm text-muted-foreground">{t("page.whatIsARun")}</p>
                  </div>
                  <Link {...runsLink(ids)} className={cn("hit-area text-sm", sentenceLink)}>
                    {t("page.allRuns")}
                  </Link>
                </div>
                <Tiles state={up} />
                <RunsByApplication project={project} health={data} />
              </section>
            )}
            {/* Read live: nothing to show of them while Local sleeps. */}
            {up && !asleep && <RunCharts ids={ids} up={up} />}
            {/* The failures grouped by the charts from revision 8 (P5 A), the last ones before. */}
            {up && !asleep && up.revision < STATS_REVISION && (
              <RecentFailures ids={ids} state={up} />
            )}
            <ApplicationCards
              project={project}
              ids={ids}
              environmentName={environment.name}
              health={data}
            />
          </div>
        )}
      </PageBody>
    </>
  );
}
