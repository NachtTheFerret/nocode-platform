import { createFileRoute } from "@tanstack/react-router";
import { List, SearchX } from "lucide-react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { LongValue } from "#src/components/copy-button";
import { usePlace } from "#src/components/environment-state";
import {
  BackLink,
  Loading,
  MissingEnvironment,
  PageLoadError,
  PageState,
  StaleNotice,
} from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import {
  environmentCrumbs,
  HeaderAction,
  PageHeader,
  runsCrumb,
} from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { RunTimeline } from "#src/components/run-timeline";
import { Diagnosis } from "#src/components/run/diagnosis";
import { OldVersion } from "#src/components/run/old-version";
import { RestoreVersion } from "#src/components/run/restore-version";
import {
  ActionsUnavailable,
  RunActionButtons,
  StoppingNotice,
  useOperatorActions,
} from "#src/components/run/run-actions";
import { RunFacts } from "#src/components/run/run-facts";
import { RunValues } from "#src/components/run/run-values";
import { PLACEHOLDER, StepDetail } from "#src/components/run/step-detail";
import { useRunVersion } from "#src/components/run/use-run-version";
import { RunStatusPill } from "#src/components/status";
import { i18n } from "#src/i18n/i18n";
import { shortId } from "#src/lib/format";
import { type EnvironmentPlace, runLink, runsLink } from "#src/lib/links";
import { useRun } from "#src/lib/run-queries";
import { failureOf, isFinal, noSuchRun, runStatus, staleRun, statusOf } from "#src/lib/runs";
import { useEngineNow } from "#src/lib/time";

// In `$runId/index.tsx` and not `$runId.tsx`: a route file whose name starts with `$` reloads the
// page of a browser test as it renders.
export const Route = createFileRoute("/projects/$project/environments/$environment/runs/$runId/")({
  validateSearch: z.object({ step: z.string().optional().catch(undefined) }),
  component: RunPage,
});

/** What a run that will not come says: one the environment does not have, or a link that is no id. */
function missingOf(error: unknown) {
  // A 400 is the platform refusing the ids of the link, before it asks the environment.
  return statusOf(error) === 404
    ? noSuchRun()
    : statusOf(error) === 400
      ? i18n.t("run:page.badLink")
      : undefined;
}

type Place = ReturnType<typeof usePlace>;

/**
 * A run of an environment, once the list of the projects gives its place; until then, that it
 * loads, that it failed, or that the environment is not there.
 */
function RunPage() {
  const { t } = useTranslation(["run", "common"]);
  const { runId, ...params } = Route.useParams();
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );

  if (!project || !environment || !place) {
    const ids: EnvironmentPlace = { ...params, projectId: "", environmentId: "" };
    const crumbs = environmentCrumbs(
      ids,
      { project: project?.name, environment: environment?.name, missing },
      runsCrumb(ids),
      { label: <code className="font-mono text-xs">{shortId(runId)}</code> },
    );
    return (
      <>
        <PageTitle
          parts={[
            missing ? t("common:missing.environment") : t("page.title", { id: shortId(runId) }),
            project?.name,
          ]}
        />
        <PageHeader crumbs={crumbs} />
        <MissingEnvironment
          query={projects}
          heading={
            <>
              {t("peek.run")} <span className="text-muted-foreground">{shortId(runId)}</span>
            </>
          }
          // In the font of the heading to come while the projects load: nothing jumps.
          headingClassName="font-mono"
          loading={t("peek.loading")}
          error={t("page.loadFailed")}
        />
      </>
    );
  }

  return <RunView ids={place} runId={runId} project={project} environment={environment} />;
}

/** The run, read by the ids of its place: its facts, its timeline, the step chosen in it. */
function RunView({
  ids,
  runId,
  project,
  environment,
}: {
  ids: EnvironmentPlace;
  runId: string;
  project: NonNullable<Place["project"]>;
  environment: NonNullable<Place["environment"]>;
}) {
  const { t } = useTranslation("run");
  const projectName = project.name;
  const { step } = Route.useSearch();
  const navigate = Route.useNavigate();
  // The same read as the side pane of the list, and the same pace: they share its cache.
  const run = useRun(ids.projectId, ids.environmentId, runId);
  const version = useRunVersion(ids, run.data);
  // The clock of Postgres at the last read (every 2 s while the run moves): the engine's clock.
  // The page does not render on the ticks of its own clock.
  const now = useEngineNow(run.data?.now);
  const operator = useOperatorActions({
    ids,
    project,
    environment,
    // The new run of a relaunch is where the operator goes next.
    onDone: (action, _target, created) => {
      if (action === "relaunch" && created) {
        void navigate(runLink({ ...ids, runId: created }));
      }
    },
  });
  const missing = run.data ? undefined : missingOf(run.error);
  const crumbs = environmentCrumbs(
    ids,
    { project: projectName, environment: environment.name, missing: false },
    runsCrumb(ids),
    { label: <code className="font-mono text-xs">{shortId(runId)}</code> },
  );
  const header = (
    <PageHeader
      crumbs={crumbs}
      environment={environment}
      actions={
        // A run that is not there has no row in the list to open.
        missing === undefined && (
          <HeaderAction
            icon={<List aria-hidden />}
            label={t("page.inList")}
            link={runsLink(ids, { run: runId })}
          />
        )
      }
    />
  );

  // The heading comes before what loads: it takes the focus after a navigation. The data is tested
  // first: a read that fails later keeps the run as it was, and says so.
  if (!run.data) {
    // In the font of the heading to come: nothing jumps when the run arrives.
    const heading = (
      <PageHeading className="font-mono">
        {t("peek.run")} <span className="text-muted-foreground">{shortId(runId)}</span>
      </PageHeading>
    );
    return (
      <>
        <PageTitle
          parts={[
            missing ? t("page.missing") : t("page.title", { id: shortId(runId) }),
            environment.name,
          ]}
        />
        {header}
        {missing ? (
          <PageState
            icon={SearchX}
            heading={<PageHeading>{t("page.missing")}</PageHeading>}
            actions={<BackLink {...runsLink(ids)}>{t("page.back")}</BackLink>}
          >
            <p>{missing}</p>
          </PageState>
        ) : run.isPending ? (
          <PageBody>
            {heading}
            <Loading>{t("peek.loading")}</Loading>
          </PageBody>
        ) : (
          <PageLoadError heading={heading} onRetry={run.refetch}>
            {failureOf(run.error)}
          </PageLoadError>
        )}
      </>
    );
  }

  const data = run.data;
  const status = runStatus(data.status);
  const chosen = step ?? data.steps.findLast((candidate) => candidate.status === "failed")?.key;
  return (
    <>
      <PageTitle parts={[data.workflow, status.label]} />
      {header}
      <PageBody>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <PageHeading className="font-mono max-md:text-lg">
              {data.workflow} <span className="text-muted-foreground">· v{data.version}</span>
            </PageHeading>
            <RunStatusPill key={data.id} status={data.status} live={!isFinal(data.status)} />
            {/* The id and its button stay together, on one line, the id cut if need be. */}
            <LongValue
              value={data.id}
              label={t("page.copyId")}
              className="text-xs text-muted-foreground"
            />
            <div className="ml-auto">
              <RunActionButtons operator={operator} run={data} />
            </div>
          </div>
          <StoppingNotice run={data} now={now} />
          <ActionsUnavailable
            operator={operator}
            workflow={data.workflow}
            environment={environment}
          />
          {operator.dialog}
          <StaleNotice query={run}>{staleRun()}</StaleNotice>
          <RunFacts run={data} now={now} />
          <OldVersion run={data} current={version.current} />
          <Diagnosis run={data} absentIn={version.absent ? environment.name : undefined} />
          {(data.status === "blocked" || version.absent) && (
            <RestoreVersion
              project={project}
              environment={environment}
              workflow={data.workflow}
              version={data.version}
            />
          )}
        </div>

        {/* `items-start`: the timeline is as tall as its steps, not as the detail beside it. */}
        <div className="grid grid-cols-1 items-start gap-4 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <RunTimeline
            // The timeline of one run: its filters, chips and sort never pass to another one, even
            // one shown at once from the cache.
            key={data.id}
            run={data}
            now={now}
            selected={chosen}
            onSelect={(key) => navigate({ search: { step: key }, replace: true })}
          />
          <div className="min-w-0 space-y-4">
            {chosen ? (
              <StepDetail
                // The detail of one run: another one never shows, even for a moment, the step of
                // this one. From step to step, it stays.
                key={runId}
                projectId={ids.projectId}
                environmentId={ids.environmentId}
                runId={runId}
                stepKey={chosen}
                run={data}
                now={now}
              />
            ) : (
              <p className={PLACEHOLDER}>{t("page.chooseStep")}</p>
            )}
          </div>
        </div>

        <RunValues key={data.id} run={data} shown={chosen} />
      </PageBody>
    </>
  );
}
