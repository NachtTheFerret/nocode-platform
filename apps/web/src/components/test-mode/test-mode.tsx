import { Link } from "@tanstack/react-router";
import { FlaskConical, Unplug } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import {
  advanceTestRun,
  startTestRun,
  useListDrafts,
  useListEnvironmentRuns,
  useListTestEmissions,
  useReadEnvironmentPlan,
} from "#src/api/generated/api";
import type { Project, ProjectEnvironmentsItem } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { QueryState, StaleNotice, StateBlock } from "#src/components/load-state";
import { useLocalKey } from "#src/components/local-link";
import { RunTimeline } from "#src/components/run-timeline";
import { RunFacts } from "#src/components/run/run-facts";
import { PLACEHOLDER, StepDetail } from "#src/components/run/step-detail";
import { useSidebarPlace } from "#src/components/sidebar-place";
import { RunStatusPill } from "#src/components/status";
import { LaunchTab, type TestWorkflow } from "#src/components/test-mode/launch-tab";
import { TestDock } from "#src/components/test-mode/test-dock";
import { useTestAction } from "#src/components/test-mode/use-test-action";
import { Time } from "#src/components/time";
import { Button, buttonVariants } from "#src/components/ui/button";
import { PageTabs } from "#src/components/ui/page-tabs";
import { overviewLink, placeOf, runLink } from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";
import { usePreference } from "#src/lib/preferences";
import { useRun } from "#src/lib/run-queries";
import { isFinal, problemOf } from "#src/lib/runs";
import {
  closedText,
  type TestedApi,
  type TestedEnvironment,
  testable,
  testedApis,
  testedEnvironmentOf,
  testedOf,
  testFailure,
  testModeClosed,
  untestable,
} from "#src/lib/test-mode";
import { useEngineNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** The runs the test mode lists: the last ones, the newest first. */
const RECENT_RUNS = 20;

/**
 * How often a test mode that is not open is asked again: Dev deployed again opens it, and each ask
 * makes the tool read the description of the app afresh.
 */
const CLOSED_POLL_MS = 15_000;

/**
 * How long after a launch the runs and the emissions are read at the pace of a run: the run an
 * emission starts may come a moment after it. Past it, with no run moving, they are read at the
 * pace of the environment: an open tab asked for them every 2 s for nothing (test of 2026-12-13).
 */
const EAGER_MS = 10_000;

/**
 * The environment the test mode drives: the one of the console, which the sidebar shows (the last
 * one visited in the project, else its Dev). The owner decided on 2026-12-09 that the test mode
 * follows it: Local or Dev. While it shows Staging or Production, which have none, the test mode
 * keeps the environment with one visited last.
 */
export function useTestedEnvironment(project: Project | undefined) {
  const { project: shown, environment } = useSidebarPlace();
  const lastTested = usePreference((preferences) => preferences.lastTested);
  return project && shown?.id === project.id
    ? testedEnvironmentOf(project, environment, lastTested)
    : undefined;
}

/** Why the test mode is not there, centred where it would be, and the way to what it needs. */
function TestModeNotice({
  heading,
  children,
  action,
  icon = FlaskConical,
}: {
  heading: string;
  children: ReactNode;
  action?: ReactNode;
  icon?: typeof FlaskConical;
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
      <StateBlock
        icon={icon}
        heading={<h2 className="text-base font-semibold text-foreground">{heading}</h2>}
        actions={action}
      >
        <p>{children}</p>
      </StateBlock>
    </div>
  );
}

/**
 * The test mode of the editor (ADR 0020, revised on 2026-12-09): the environment chosen, Local or
 * Dev, driven from the editor. Its workflows are started as they are in real use, their runs shown
 * with the timeline of the console until the organigramme comes, and its emissions at hand. Local
 * is read by this browser, Dev through the tool; Staging and Production have none.
 */
export function TestMode({ project }: { project: Project }) {
  const environment = useTestedEnvironment(project);
  if (!environment) {
    return (
      <TestModeNotice heading="Mode test">
        Ce projet n'a pas d'environnement : le mode test tourne sur Local et sur Dev.
      </TestModeNotice>
    );
  }
  const heading = `Mode test · ${environment.name}`;
  if (!testable(environment)) {
    return <TestModeNotice heading={heading}>{untestable(environment)}</TestModeNotice>;
  }
  if (environment.readByBrowser) {
    return <LocalTestMode key={environment.id} project={project} local={environment} />;
  }
  return <EnvironmentTestMode key={environment.id} project={project} environment={environment} />;
}

function LocalTestMode({ project, local }: { project: Project; local: ProjectEnvironmentsItem }) {
  const key = useLocalKey(project.id, local.id);
  if (key === null) {
    return (
      <TestModeNotice
        heading={`Mode test · ${local.name}`}
        icon={Unplug}
        action={
          <Link {...overviewLink(placeOf(project, local))} className={buttonVariants()}>
            Relier votre projet local
          </Link>
        }
      >
        Ce navigateur n'a pas encore la clé de votre projet local : reliez-le depuis son tableau de
        bord, puis revenez ici.
      </TestModeNotice>
    );
  }
  return <EnvironmentTestMode project={project} environment={local} />;
}

function EnvironmentTestMode({
  project,
  environment,
}: {
  project: Project;
  environment: ProjectEnvironmentsItem;
}) {
  const tested = testedOf(project, environment);
  const apis = testedApis(project, environment);
  if (apis.length === 0) {
    return (
      <TestModeNotice heading={`Mode test · ${tested.name}`}>
        {tested.name} ne déploie aucune API : rien à tester.
      </TestModeNotice>
    );
  }
  return <Tested tested={tested} apis={apis} />;
}

function Tested({ tested, apis }: { tested: TestedEnvironment; apis: TestedApi[] }) {
  const { projectId, environmentId } = tested;
  const plan = useReadEnvironmentPlan(projectId, environmentId, { query: { staleTime: 30_000 } });
  // A launch: read at the pace of a run for a while, the timer started again by each launch.
  const [launches, setLaunches] = useState(0);
  const [eager, setEager] = useState(false);
  useEffect(() => {
    if (launches === 0) return;
    const timer = setTimeout(() => setEager(false), EAGER_MS);
    return () => clearTimeout(timer);
  }, [launches]);
  const runs = useListEnvironmentRuns(
    projectId,
    environmentId,
    { limit: RECENT_RUNS },
    {
      query: {
        refetchInterval: (query) =>
          eager || query.state.data?.runs.some((run) => !isFinal(run.status))
            ? POLL_MS.run
            : POLL_MS.environment,
        retry: false,
      },
    },
  );
  const moving = eager || (runs.data?.runs.some((run) => !isFinal(run.status)) ?? false);
  // Dev has only what is committed on its branch: what waits in drafts is said where a workflow
  // is looked for. Local runs the files of its own machine.
  const drafts = useListDrafts(
    projectId,
    { branch: tested.branch ?? "" },
    { query: { enabled: !tested.local && tested.branch !== null, staleTime: 10_000 } },
  );
  // The emissions of the first API: the engine of the project is one, whatever API it asks.
  const emissions = useListTestEmissions(
    projectId,
    environmentId,
    apis[0]!.applicationId,
    {},
    {
      query: {
        refetchInterval: (query) =>
          testModeClosed(query.state.error)
            ? CLOSED_POLL_MS
            : moving
              ? POLL_MS.run
              : POLL_MS.environment,
        retry: false,
      },
    },
  );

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

  // A test mode that is not open there, or that the project does not have: nothing to drive.
  if (
    !emissions.data &&
    emissions.isError &&
    (testModeClosed(emissions.error) || problemOf(emissions.error) === "outdated")
  ) {
    return (
      <TestModeNotice
        heading={`Mode test · ${tested.name}`}
        action={
          tested.local ? undefined : (
            <Link {...overviewLink(tested)} className={buttonVariants()}>
              Ouvrir le tableau de bord de {tested.name}
            </Link>
          )
        }
      >
        {testModeClosed(emissions.error)
          ? closedText(tested)
          : testFailure(emissions.error, apis[0], tested, "")}
      </TestModeNotice>
    );
  }

  const listed = runs.data?.runs ?? [];
  // Nothing chosen: the newest run, the one just started once it is there.
  const showNewest = () => {
    setChosenRun(undefined);
    setChosenStep(undefined);
    setEager(true);
    setLaunches((count) => count + 1);
    void runs.refetch();
    void emissions.refetch();
  };
  const inRequest = workflows.some((workflow) => workflow.inRequest);
  const runId = chosenRun ?? listed[0]?.id;
  const lastPayloadOf = (event: string) =>
    emissions.data?.emissions.findLast((emission) => emission.event === event)?.payload;

  // Whether Local answers is said by the state of the project, in the header of the editor; whether
  // Dev does, by the sidebar.
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] grid-rows-[minmax(0,1fr)_minmax(10rem,16rem)]">
      <section aria-label={`Runs de ${tested.name}`} className="flex min-h-0 flex-col">
        <nav aria-label="Derniers runs" className="max-h-36 shrink-0 overflow-auto border-b">
          <StaleNotice query={runs} className="border-b px-3 py-2">
            Les runs n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
          </StaleNotice>
          {/* Loading and failed, in a margin of their own; the rows have theirs. */}
          <div className={runs.data ? undefined : "p-3"}>
            <QueryState query={runs} loading="Chargement des runs…">
              {(data) =>
                data.runs.length === 0 ? (
                  <p className={cn(PLACEHOLDER, "p-3")}>
                    Aucun run dans {tested.name} : lancez un workflow, à droite.
                  </p>
                ) : (
                  <ul className="flex flex-col">
                    {data.runs.map((run) => (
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
                )
              }
            </QueryState>
          </div>
        </nav>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {runId ? (
            <TestRun
              key={runId}
              tested={tested}
              runId={runId}
              step={chosenStep}
              appOf={appOf}
              onStep={(key) => {
                setChosenStep(key);
                setDrawer("step");
              }}
              onLaunched={showNewest}
            />
          ) : (
            <p className={PLACEHOLDER}>
              Le run lancé s'affiche ici, étape par étape.
              {inRequest &&
                " Un workflow qui répond dans la requête n'en laisse pas : sa réponse s'affiche sous la requête, à droite."}
            </p>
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
                  tested={tested}
                  workflows={workflows}
                  chosen={chosenWorkflow}
                  onChoose={setChosenWorkflow}
                  lastPayloadOf={lastPayloadOf}
                  onLaunched={showNewest}
                  pending={drafts.data?.drafts.length ?? 0}
                />
              ),
            },
            {
              value: "step",
              label: chosenStep ? `Étape ${chosenStep}` : "Étape",
              content:
                runId && chosenStep ? (
                  <TestStep tested={tested} runId={runId} stepKey={chosenStep} />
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
        tested={tested}
        apis={apis}
        emissions={emissions.data?.emissions}
        emissionsFailure={
          emissions.isError
            ? {
                summary: `Les émissions de ${tested.name} n'ont pas pu se lire.`,
                reason: testFailure(emissions.error, apis[0], tested, ""),
              }
            : undefined
        }
      />
    </div>
  );
}

/** A run of the test mode: its facts, its timeline, and what can be done to it. */
function TestRun({
  tested,
  runId,
  step,
  appOf,
  onStep,
  onLaunched,
}: {
  tested: TestedEnvironment;
  runId: string;
  step: string | undefined;
  appOf: (workflow: string) => TestedApi | undefined;
  onStep: (key: string) => void;
  onLaunched: () => void;
}) {
  const { projectId, environmentId } = tested;
  const run = useRun(projectId, environmentId, runId);
  const now = useEngineNow(run.data?.now);
  const action = useTestAction(tested, "L'action a échoué.");
  if (!run.data) {
    return (
      <p className={PLACEHOLDER}>
        {run.isError ? "Ce run n'a pas pu se lire." : "Chargement du run…"}
      </p>
    );
  }
  const data = run.data;
  const api = appOf(data.workflow);
  // What it did shows at once: the run is read again.
  const act = (target: TestedApi, call: () => Promise<unknown>) =>
    action.run(target, async () => {
      await call();
      void run.refetch();
    });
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
              disabled={action.busy}
              onClick={() =>
                void act(api, () =>
                  advanceTestRun(projectId, environmentId, api.applicationId, data.id),
                )
              }
            >
              Avancer le temps
            </Button>
          )}
          {api && (
            <Button
              size="sm"
              variant="outline"
              disabled={action.busy}
              onClick={() =>
                void act(api, async () => {
                  await startTestRun(projectId, environmentId, api.applicationId, {
                    workflow: data.workflow,
                    input: data.input,
                  });
                  onLaunched();
                })
              }
            >
              Relancer avec la même entrée
            </Button>
          )}
          <Link
            {...runLink({ ...tested, runId: data.id })}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            Ouvrir dans la console
          </Link>
        </div>
      </div>
      <FormError message={action.failure} />
      <RunFacts run={data} now={now} />
      <RunTimeline run={data} now={now} selected={step} onSelect={onStep} />
    </div>
  );
}

/** The step chosen in the run, in the drawer: what it worked on, gave, or why it failed. */
function TestStep({
  tested,
  runId,
  stepKey,
}: {
  tested: TestedEnvironment;
  runId: string;
  stepKey: string;
}) {
  const run = useRun(tested.projectId, tested.environmentId, runId);
  const now = useEngineNow(run.data?.now);
  if (!run.data) {
    return <p className={PLACEHOLDER}>Chargement du run…</p>;
  }
  return (
    <StepDetail
      key={runId}
      projectId={tested.projectId}
      environmentId={tested.environmentId}
      runId={runId}
      stepKey={stepKey}
      run={run.data}
      now={now}
    />
  );
}
