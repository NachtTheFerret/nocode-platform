import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, List } from "lucide-react";
import { z } from "zod";

import { CopyButton } from "#src/components/copy-button";
import { usePlace } from "#src/components/environment-state";
import { MissingEnvironment, QueryState, StaleNotice } from "#src/components/load-state";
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
import { RunFacts } from "#src/components/run/run-facts";
import { RunValues } from "#src/components/run/run-values";
import { PLACEHOLDER, StepDetail } from "#src/components/run/step-detail";
import { RunStatusPill } from "#src/components/status";
import { buttonVariants } from "#src/components/ui/button";
import { shortId } from "#src/lib/format";
import { type EnvironmentPlace, runsLink } from "#src/lib/links";
import { useRun } from "#src/lib/run-queries";
import { isFinal, NO_SUCH_RUN, runStatus, STALE_RUN, statusOf } from "#src/lib/runs";
import { useEngineNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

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
    ? NO_SUCH_RUN
    : statusOf(error) === 400
      ? "Ce lien ne désigne aucun run : son identifiant n'est pas valide."
      : undefined;
}

type Place = ReturnType<typeof usePlace>;

/**
 * A run of an environment, once the list of the projects gives its place; until then, that it
 * loads, that it failed, or that the environment is not there.
 */
function RunPage() {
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
          parts={[missing ? "Environnement introuvable" : `Run ${shortId(runId)}`, project?.name]}
        />
        <PageHeader crumbs={crumbs} />
        <PageBody>
          {/* In the font of the heading to come while the projects load: nothing jumps. */}
          <PageHeading className={cn(!missing && "font-mono")}>
            {missing ? (
              "Environnement introuvable"
            ) : (
              <>
                Run <span className="text-muted-foreground">{shortId(runId)}</span>
              </>
            )}
          </PageHeading>
          <MissingEnvironment
            query={projects}
            loading="Chargement du run…"
            error="Le run n'a pas pu se charger."
          />
        </PageBody>
      </>
    );
  }

  return <RunView ids={place} runId={runId} projectName={project.name} environment={environment} />;
}

/** The run, read by the ids of its place: its facts, its timeline, the step chosen in it. */
function RunView({
  ids,
  runId,
  projectName,
  environment,
}: {
  ids: EnvironmentPlace;
  runId: string;
  projectName: string;
  environment: NonNullable<Place["environment"]>;
}) {
  const { step } = Route.useSearch();
  const navigate = Route.useNavigate();
  // The same read as the side pane of the list, and the same pace: they share its cache.
  const run = useRun(ids.projectId, ids.environmentId, runId);
  // The clock of Postgres at the last read (every 2 s while the run moves): the engine's clock.
  // The page does not render on the ticks of its own clock.
  const now = useEngineNow(run.data?.now);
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
            label="Dans la liste"
            link={runsLink(ids, { run: runId })}
          />
        )
      }
    />
  );

  // The heading comes before what loads: it takes the focus after a navigation. The data is tested
  // first: a read that fails later keeps the run as it was, and says so.
  if (!run.data) {
    return (
      <>
        <PageTitle
          parts={[missing ? "Run introuvable" : `Run ${shortId(runId)}`, environment.name]}
        />
        {header}
        <PageBody>
          {/* In the font of the heading to come: nothing jumps when the run arrives. */}
          <PageHeading className={cn(missing === undefined && "font-mono")}>
            {missing ? (
              "Run introuvable"
            ) : (
              <>
                Run <span className="text-muted-foreground">{shortId(runId)}</span>
              </>
            )}
          </PageHeading>
          <QueryState
            query={run}
            loading="Chargement du run…"
            missing={(error) =>
              missingOf(error) && (
                <span className="flex flex-col items-start gap-3">
                  <span className={PLACEHOLDER}>{missingOf(error)}</span>
                  <Link
                    {...runsLink(ids)}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    <ArrowLeft aria-hidden /> Revenir aux runs
                  </Link>
                </span>
              )
            }
          >
            {() => null}
          </QueryState>
        </PageBody>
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
            {/* The id and its button stay together: they go to a line of their own. */}
            <span className="inline-flex min-w-0 items-center gap-0.5">
              <code className="font-mono text-xs wrap-anywhere text-muted-foreground">
                {data.id}
              </code>
              <CopyButton value={data.id} label="Copier l'identifiant du run" />
            </span>
          </div>
          <StaleNotice query={run}>{STALE_RUN}</StaleNotice>
          <RunFacts run={data} now={now} />
          <Diagnosis run={data} />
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
              <p className={PLACEHOLDER}>
                Choisissez une étape dans la chronologie pour voir ce sur quoi elle a travaillé.
              </p>
            )}
          </div>
        </div>

        <RunValues key={data.id} run={data} shown={chosen} />
      </PageBody>
    </>
  );
}
