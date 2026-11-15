import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { useListEnvironmentRuns, useReadEnvironmentPlan } from "#src/api/generated/api";
import type { Project, ProjectEnvironmentsItem } from "#src/api/generated/api.schemas";
import { useLocalKey } from "#src/components/local-link";
import { RunTimeline } from "#src/components/run-timeline";
import { RunFacts } from "#src/components/run/run-facts";
import { PLACEHOLDER, StepDetail } from "#src/components/run/step-detail";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { RunStatusPill } from "#src/components/status";
import { LaunchTab, type TestWorkflow } from "#src/components/test-mode/launch-tab";
import { TestDock } from "#src/components/test-mode/test-dock";
import { Time } from "#src/components/time";
import { Button, buttonVariants } from "#src/components/ui/button";
import { PageTabs } from "#src/components/ui/page-tabs";
import { newEnvironmentLink, overviewLink, runLink, type EnvironmentPlace } from "#src/lib/links";
import {
  advanceRun,
  type LocalApi,
  type LocalPlace,
  listEmissions,
  startRun,
  TestModeError,
} from "#src/lib/local/test-mode";
import { POLL_MS } from "#src/lib/polling";
import { useRun } from "#src/lib/run-queries";
import { isFinal } from "#src/lib/runs";
import { useEngineNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** The runs of Local the test mode lists: the last ones, the newest first. */
const RECENT_RUNS = 20;

/**
 * The test mode of the editor (ADR 0020): the project running on this machine, Local, read and
 * driven from this browser. Its workflows are started as they are in real use, their runs shown
 * with the timeline of the console until the organigramme comes, and its emissions and database
 * at hand. Nothing passes through the server of the tool.
 */
export function TestMode({ project }: { project: Project }) {
  const local = project.environments.find((environment) => environment.readByBrowser);
  if (!local) {
    return (
      <div className="flex max-w-prose flex-col gap-3 p-6 text-sm">
        <h2 className="text-base font-semibold">Mode test</h2>
        <p>
          Le mode test tourne sur Local, le projet que <code className="font-mono">pnpm dev</code>{" "}
          lance sur votre machine, et que ce navigateur lit directement. Ce projet n'a pas encore
          d'environnement « Sur votre machine ».
        </p>
        <div>
          <Link
            {...newEnvironmentLink(project.slug)}
            className={buttonVariants({ variant: "outline" })}
          >
            Ajouter un environnement
          </Link>
        </div>
      </div>
    );
  }
  return <LocalTestMode key={local.id} project={project} local={local} />;
}

function LocalTestMode({ project, local }: { project: Project; local: ProjectEnvironmentsItem }) {
  const key = useLocalKey(project.id, local.id);
  const slugs = { project: project.slug, environment: local.slug };
  if (key === null) {
    return (
      <div className="flex max-w-prose flex-col gap-3 p-6 text-sm">
        <h2 className="text-base font-semibold">Mode test</h2>
        <p>
          Ce navigateur n'a pas encore la clé de votre projet local : reliez-le depuis son tableau
          de bord, puis revenez ici.
        </p>
        <div>
          <Link {...overviewLink(slugs)} className={buttonVariants({ variant: "outline" })}>
            Relier votre projet local
          </Link>
        </div>
      </div>
    );
  }
  return <Linked project={project} local={local} />;
}

function Linked({ project, local }: { project: Project; local: ProjectEnvironmentsItem }) {
  const place: LocalPlace = { projectId: project.id, environmentId: local.id };
  const ids: EnvironmentPlace = {
    project: project.slug,
    environment: local.slug,
    projectId: project.id,
    environmentId: local.id,
  };
  const apis: LocalApi[] = local.deployments.flatMap((deployment) => {
    const application = project.applications.find((item) => item.id === deployment.applicationId);
    return application?.type === "api"
      ? [
          {
            applicationId: application.id,
            slug: application.slug,
            name: application.name,
            url: deployment.url,
          },
        ]
      : [];
  });
  const health = useEnvironmentHealth(ids);
  const plan = useReadEnvironmentPlan(project.id, local.id, { query: { staleTime: 30_000 } });
  const runs = useListEnvironmentRuns(
    project.id,
    local.id,
    { limit: RECENT_RUNS },
    { query: { refetchInterval: POLL_MS.run, retry: false } },
  );
  const emissions = useQuery({
    queryKey: ["local-emissions", local.id],
    queryFn: () => listEmissions(place, apis[0]!),
    enabled: apis.length > 0,
    refetchInterval: POLL_MS.run,
    retry: false,
  });

  const workflows: TestWorkflow[] = (plan.data?.applications ?? []).flatMap((application) => {
    const api = apis.find((candidate) => candidate.applicationId === application.applicationId);
    return api && application.plan
      ? application.plan.workflows.map((workflow) => {
          const version =
            workflow.versions.find((candidate) => candidate.version === workflow.version) ??
            workflow.versions.at(-1);
          return {
            slug: workflow.slug,
            name: workflow.name,
            api,
            inRequest: workflow.inRequest,
            trigger: version?.trigger ?? { type: "manual" },
          };
        })
      : [];
  });
  const appOf = (workflow: string) =>
    workflows.find((candidate) => candidate.slug === workflow)?.api;

  const [chosenRun, setChosenRun] = useState<string>();
  const [chosenStep, setChosenStep] = useState<string>();
  const [drawer, setDrawer] = useState<"launch" | "step">("launch");
  const [chosenWorkflow, setChosenWorkflow] = useState<string>();
  const listed = runs.data?.runs ?? [];
  // Nothing chosen: the newest run, the one just started once it is there.
  const launched = () => {
    setChosenRun(undefined);
    setChosenStep(undefined);
    void runs.refetch();
    void emissions.refetch();
  };
  const runId = chosenRun ?? listed[0]?.id;
  const lastPayloadOf = (event: string) =>
    emissions.data?.emissions.findLast((emission) => emission.event === event)?.payload;

  const answering = (health.data?.applications ?? []).filter((item) => item.state === "up");
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] grid-rows-[auto_minmax(0,1fr)_minmax(10rem,16rem)]">
      <section
        aria-label="Votre projet local"
        className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-2 text-sm"
      >
        <span className="font-medium">Mode test</span>
        <span className="text-muted-foreground">Local · votre machine</span>
        {apis.map((api) => {
          const state = health.data?.applications.find(
            (item) => item.applicationId === api.applicationId,
          )?.state;
          return (
            <span key={api.applicationId} className="inline-flex items-baseline gap-1.5">
              <span>{api.name}</span>
              <code className="font-mono text-xs text-muted-foreground">
                {api.url.replace(/^https?:\/\//, "")}
              </code>
              <span className={state === "up" ? "text-status-completed" : "text-muted-foreground"}>
                {state === undefined ? "…" : state === "up" ? "répond" : "ne répond pas"}
              </span>
            </span>
          );
        })}
        {health.data && answering.length === 0 && (
          <span>
            Lancez votre projet : <code className="font-mono">pnpm dev</code>
          </span>
        )}
      </section>

      <section aria-label="Runs de Local" className="flex min-h-0 flex-col">
        <nav aria-label="Derniers runs" className="max-h-36 shrink-0 overflow-auto border-b">
          {listed.length === 0 ? (
            <p className={cn(PLACEHOLDER, "p-3")}>
              Aucun run dans Local : lancez un workflow, à droite.
            </p>
          ) : (
            <ul className="flex flex-col">
              {listed.map((run) => (
                <li key={run.id}>
                  <button
                    type="button"
                    aria-current={run.id === runId ? "true" : undefined}
                    onClick={() => {
                      setChosenRun(run.id);
                      setChosenStep(undefined);
                    }}
                    className="flex w-full items-center gap-3 border-b px-3 py-1.5 text-left text-sm hover:bg-muted/40 aria-[current=true]:bg-muted/60"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">
                      {run.workflow}
                    </span>
                    <RunStatusPill status={run.status} />
                    <span className="text-xs text-muted-foreground">
                      <Time value={run.createdAt} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </nav>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {runId ? (
            <TestRun
              key={runId}
              place={place}
              ids={ids}
              runId={runId}
              step={chosenStep}
              appOf={appOf}
              onStep={(key) => {
                setChosenStep(key);
                setDrawer("step");
              }}
              onLaunched={launched}
            />
          ) : (
            <p className={PLACEHOLDER}>Le run lancé s'affiche ici, étape par étape.</p>
          )}
        </div>
      </section>

      <aside
        aria-label="Lancer et inspecter"
        className="row-span-2 min-h-0 overflow-auto border-l p-4"
      >
        <PageTabs
          label="Lancer et inspecter"
          value={drawer}
          onChange={setDrawer}
          tabs={[
            {
              value: "launch",
              label: "Lancer",
              content: (
                <LaunchTab
                  place={place}
                  workflows={workflows}
                  chosen={chosenWorkflow}
                  onChoose={setChosenWorkflow}
                  lastPayloadOf={lastPayloadOf}
                  onLaunched={launched}
                />
              ),
            },
            {
              value: "step",
              label: chosenStep ? `Étape ${chosenStep}` : "Étape",
              content:
                runId && chosenStep ? (
                  <TestStep ids={ids} runId={runId} stepKey={chosenStep} />
                ) : (
                  <p className={PLACEHOLDER}>
                    Choisissez une étape du run pour voir ce sur quoi elle a travaillé.
                  </p>
                ),
            },
          ]}
        />
      </aside>

      <TestDock
        place={place}
        api={apis[0]}
        emissions={emissions.data?.emissions}
        emissionsFailure={
          emissions.error instanceof TestModeError ? emissions.error.message : undefined
        }
        onReset={() => {
          setChosenRun(undefined);
          setChosenStep(undefined);
          void runs.refetch();
          void emissions.refetch();
        }}
      />
    </div>
  );
}

/** A run of the test mode: its facts, its timeline, and what can be done to it. */
function TestRun({
  place,
  ids,
  runId,
  step,
  appOf,
  onStep,
  onLaunched,
}: {
  place: LocalPlace;
  ids: EnvironmentPlace;
  runId: string;
  step: string | undefined;
  appOf: (workflow: string) => LocalApi | undefined;
  onStep: (key: string) => void;
  onLaunched: () => void;
}) {
  const run = useRun(ids.projectId, ids.environmentId, runId);
  const now = useEngineNow(run.data?.now);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  if (!run.data) {
    return (
      <p className={PLACEHOLDER}>
        {run.isError ? "Ce run n'a pas pu se lire." : "Chargement du run…"}
      </p>
    );
  }
  const data = run.data;
  const api = appOf(data.workflow);
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(undefined);
    try {
      await action();
      void run.refetch();
    } catch (error) {
      setFailure(error instanceof TestModeError ? error.message : "L'action a échoué.");
    } finally {
      setBusy(false);
    }
  };
  const asleep = data.status === "sleeping" || data.status === "waiting";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="font-mono text-base font-semibold">
          {data.workflow} <span className="text-muted-foreground">· v{data.version}</span>
        </h2>
        <RunStatusPill status={data.status} live={!isFinal(data.status)} />
        <div className="ml-auto flex flex-wrap gap-2">
          {asleep && api && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void act(() => advanceRun(place, api, data.id))}
            >
              Avancer le temps
            </Button>
          )}
          {api && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await startRun(place, api, data.workflow, data.input);
                  onLaunched();
                })
              }
            >
              Relancer avec la même entrée
            </Button>
          )}
          <Link
            {...runLink({ ...ids, runId: data.id })}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            Ouvrir dans la console
          </Link>
        </div>
      </div>
      {failure !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <RunFacts run={data} now={now} />
      <RunTimeline run={data} now={now} selected={step} onSelect={onStep} />
    </div>
  );
}

/** The step chosen in the run, in the drawer: what it worked on, gave, or why it failed. */
function TestStep({
  ids,
  runId,
  stepKey,
}: {
  ids: EnvironmentPlace;
  runId: string;
  stepKey: string;
}) {
  const run = useRun(ids.projectId, ids.environmentId, runId);
  const now = useEngineNow(run.data?.now);
  if (!run.data) {
    return <p className={PLACEHOLDER}>Chargement du run…</p>;
  }
  return (
    <StepDetail
      key={runId}
      projectId={ids.projectId}
      environmentId={ids.environmentId}
      runId={runId}
      stepKey={stepKey}
      run={run.data}
      now={now}
    />
  );
}
