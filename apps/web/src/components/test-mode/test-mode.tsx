import type { SchemaField } from "@repo/element-index";
import { Link } from "@tanstack/react-router";
import { FlaskConical, Unplug } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  advanceTestRun,
  relaunchRun,
  startTestRun,
  useListDrafts,
  useListEnvironmentRuns,
  useListEnvironmentWorkflows,
  useListTestEmissions,
  useReadEnvironmentPlan,
} from "#src/api/generated/api";
import type { AdminRun, Project, ProjectEnvironmentsItem } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { QueryState, StaleNotice, StateBlock } from "#src/components/load-state";
import { useLocalKey } from "#src/components/local-link";
import { RunTimeline } from "#src/components/run-timeline";
import { Diagnosis } from "#src/components/run/diagnosis";
import { RunFacts } from "#src/components/run/run-facts";
import { PLACEHOLDER, StepDetail } from "#src/components/run/step-detail";
import { useRunVersion } from "#src/components/run/use-run-version";
import { useSidebarPlace } from "#src/components/sidebar-place";
import { RunStatusPill } from "#src/components/status";
import {
  emit,
  JsonLaunch,
  LaunchTab,
  type TestWorkflow,
} from "#src/components/test-mode/launch-tab";
import { TestDock } from "#src/components/test-mode/test-dock";
import { useTestAction } from "#src/components/test-mode/use-test-action";
import { Time } from "#src/components/time";
import { Button, buttonVariants } from "#src/components/ui/button";
import { PageTabs } from "#src/components/ui/page-tabs";
import { exampleOfFields, matching } from "#src/lib/json-schema";
import { overviewLink, placeOf, runLink } from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";
import { usePreference } from "#src/lib/preferences";
import { actionsOf } from "#src/lib/run-actions";
import { useRun, useStep } from "#src/lib/run-queries";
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

/** What the editor knows of the code it tests: the workflow of the file open, each event's schema. */
export interface TestSource {
  /** The file open in the editor. */
  file?: string | undefined;
  /** The slug of the workflow the open file declares. */
  opened?: string | undefined;
  /** The fields of each event, by name, as the index of the branch reads them. */
  eventFields?: ReadonlyMap<string, readonly SchemaField[]> | undefined;
}

/**
 * The test mode of the editor (ADR 0020, revised on 2026-12-09): the environment chosen, Local or
 * Dev, driven from the editor. Its workflows are started as they are in real use, their runs shown
 * with the timeline of the console until the organigramme comes, and its emissions at hand. Local
 * is read by this browser, Dev through the tool; Staging and Production have none.
 */
export function TestMode({ project, source = {} }: { project: Project; source?: TestSource }) {
  const { t } = useTranslation("testMode");
  const environment = useTestedEnvironment(project);
  if (!environment) {
    return <TestModeNotice heading={t("title")}>{t("noEnvironment")}</TestModeNotice>;
  }
  const heading = t("titleIn", { environment: environment.name });
  if (!testable(environment)) {
    return <TestModeNotice heading={heading}>{untestable(environment)}</TestModeNotice>;
  }
  if (environment.readByBrowser) {
    return (
      <LocalTestMode key={environment.id} project={project} local={environment} source={source} />
    );
  }
  return (
    <EnvironmentTestMode
      key={environment.id}
      project={project}
      environment={environment}
      source={source}
    />
  );
}

function LocalTestMode({
  project,
  local,
  source,
}: {
  project: Project;
  local: ProjectEnvironmentsItem;
  source: TestSource;
}) {
  const { t } = useTranslation("testMode");
  const key = useLocalKey(project.id, local.id);
  if (key === null) {
    return (
      <TestModeNotice
        heading={t("titleIn", { environment: local.name })}
        icon={Unplug}
        action={
          <Link {...overviewLink(placeOf(project, local))} className={buttonVariants()}>
            {t("link")}
          </Link>
        }
      >
        {t("unlinked")}
      </TestModeNotice>
    );
  }
  return <EnvironmentTestMode project={project} environment={local} source={source} />;
}

function EnvironmentTestMode({
  project,
  environment,
  source,
}: {
  project: Project;
  environment: ProjectEnvironmentsItem;
  source: TestSource;
}) {
  const { t } = useTranslation("testMode");
  const tested = testedOf(project, environment);
  const apis = testedApis(project, environment);
  if (apis.length === 0) {
    return (
      <TestModeNotice heading={t("titleIn", { environment: tested.name })}>
        {t("nothingToTest", { environment: tested.name })}
      </TestModeNotice>
    );
  }
  return <Tested tested={tested} apis={apis} source={source} />;
}

function Tested({
  tested,
  apis,
  source,
}: {
  tested: TestedEnvironment;
  apis: TestedApi[];
  source: TestSource;
}) {
  const { t } = useTranslation(["testMode", "common"]);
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

  // Which of its workflows are cut: one that is takes no run, of an event or of a launch, and an
  // emission said nothing of it (test of 2026-12-15, L11). Not read: nothing is said.
  const states = useListEnvironmentWorkflows(projectId, environmentId, {
    query: { refetchInterval: POLL_MS.environment, retry: false },
  });
  const cut = new Set(
    states.data?.workflows.filter((state) => !state.enabled).map((state) => state.slug),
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
            cut: !workflow.inRequest && cut.has(workflow.slug),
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
  // The workflow of the file open first: the list offered another, never it (J40). One chosen
  // stays chosen until another file is open, even when the index is read after it.
  const [choice, setChoice] = useState<{ slug: string; file: string | undefined }>();
  const chosenWorkflow =
    choice !== undefined && choice.file === source.file ? choice.slug : source.opened;
  // What was typed to launch each workflow, kept while another is chosen (J40).
  const [kept] = useState(() => new Map<string, unknown>());
  // Counts the workflows enabled again: the refusals said while one was disabled go with it, the
  // run and the launch that said them being drawn again (#457).
  const [enabledAgain, setEnabledAgain] = useState(0);

  // A test mode that is not open there, or that the project does not have: nothing to drive.
  if (
    !emissions.data &&
    emissions.isError &&
    (testModeClosed(emissions.error) || problemOf(emissions.error) === "outdated")
  ) {
    return (
      <TestModeNotice
        heading={t("titleIn", { environment: tested.name })}
        action={
          tested.local ? undefined : (
            <Link {...overviewLink(tested)} className={buttonVariants()}>
              {t("openDashboard", { environment: tested.name })}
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
  const readEagerly = () => {
    setEager(true);
    setLaunches((count) => count + 1);
    void runs.refetch();
    void emissions.refetch();
  };
  // Nothing chosen: the newest run, the one just started once it is there.
  const showNewest = () => {
    setChosenRun(undefined);
    setChosenStep(undefined);
    readEagerly();
  };
  const inRequest = workflows.some((workflow) => workflow.inRequest);
  const runId = chosenRun ?? listed[0]?.id;
  const lastPayloadOf = (event: string) =>
    emissions.data?.emissions.findLast((emission) => emission.event === event)?.payload;

  // Whether Local answers is said by the state of the project, in the header of the editor; whether
  // Dev does, by the sidebar.
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] grid-rows-[minmax(0,1fr)_minmax(10rem,16rem)]">
      <section
        aria-label={t("runs.of", { environment: tested.name })}
        className="flex min-h-0 flex-col"
      >
        <nav aria-label={t("runs.latest")} className="max-h-36 shrink-0 overflow-auto border-b">
          <StaleNotice query={runs} className="border-b px-3 py-2">
            {t("common:stale.runs")}
          </StaleNotice>
          {/* Loading and failed, in a margin of their own; the rows have theirs. */}
          <div className={runs.data ? undefined : "p-3"}>
            <QueryState query={runs} loading={t("runs.loading")}>
              {(data) =>
                data.runs.length === 0 ? (
                  <p className={cn(PLACEHOLDER, "p-3")}>
                    {t("runs.none", { environment: tested.name })}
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
              key={`${runId}:${enabledAgain}`}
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
              {t("runs.shownHere")}
              {inRequest && ` ${t("runs.inRequest")}`}
            </p>
          )}
        </div>
      </section>

      <aside
        aria-label={t("launch.panel")}
        className="row-span-2 min-h-0 overflow-auto border-l p-4"
      >
        <PageTabs
          label={t("launch.panel")}
          value={drawer}
          onChange={setDrawer}
          tabs={[
            {
              value: "launch",
              label: t("launch.title"),
              content: (
                <LaunchTab
                  key={enabledAgain}
                  tested={tested}
                  workflows={workflows}
                  chosen={chosenWorkflow}
                  onChoose={(slug) => setChoice({ slug, file: source.file })}
                  kept={kept}
                  eventFields={source.eventFields}
                  lastPayloadOf={lastPayloadOf}
                  onLaunched={showNewest}
                  onEnabled={() => {
                    setEnabledAgain((times) => times + 1);
                    void states.refetch();
                  }}
                  pending={drafts.data?.drafts.length ?? 0}
                />
              ),
            },
            {
              value: "step",
              label: chosenStep ? t("step.named", { step: chosenStep }) : t("common:words.step"),
              content:
                runId && chosenStep ? (
                  <TestStep
                    tested={tested}
                    runId={runId}
                    stepKey={chosenStep}
                    appOf={appOf}
                    eventFields={source.eventFields}
                    kept={kept}
                    onEmitted={() => {
                      // The run answered stays shown: the same event may start another, newer.
                      setChosenRun(runId);
                      readEagerly();
                    }}
                  />
                ) : (
                  <p className={PLACEHOLDER}>{t("step.choose")}</p>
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
                summary: t("emissions.unread", { environment: tested.name }),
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
  const { t } = useTranslation("testMode");
  const { projectId, environmentId } = tested;
  const run = useRun(projectId, environmentId, runId);
  const now = useEngineNow(run.data?.now);
  const { absent } = useRunVersion(tested, run.data);
  const action = useTestAction(tested, t("actionFailed"));
  if (!run.data) {
    return <p className={PLACEHOLDER}>{run.isError ? t("runs.unread") : t("runs.loadingOne")}</p>;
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
          {/* Without the code of its version, no app takes it: it was refused as a run the app
              does not have, with the run in sight under it (K23). */}
          {asleep && api && !absent && (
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
              {t("runs.advance")}
            </Button>
          )}
          {api && (
            <Button
              size="sm"
              variant="outline"
              disabled={action.busy}
              onClick={() =>
                void act(api, async () => {
                  // A relaunch, when the run is one the app relaunches and says so (revision 17):
                  // each of the two runs then names the other (K25). Else a run like another.
                  if (
                    data.relaunchOf !== undefined &&
                    actionsOf(data.status).includes("relaunch")
                  ) {
                    await relaunchRun(projectId, environmentId, api.applicationId, data.id);
                  } else {
                    await startTestRun(projectId, environmentId, api.applicationId, {
                      workflow: data.workflow,
                      input: data.input,
                    });
                  }
                  onLaunched();
                })
              }
            >
              {t("runs.again")}
            </Button>
          )}
          <Link
            {...runLink({ ...tested, runId: data.id })}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            {t("runs.open")}
          </Link>
        </div>
      </div>
      <FormError message={action.failure} />
      {absent && <Diagnosis run={data} absentIn={tested.name} />}
      <RunFacts run={data} now={now} />
      <RunTimeline run={data} now={now} selected={step} onSelect={onStep} />
    </div>
  );
}

interface TestStepProps {
  tested: TestedEnvironment;
  runId: string;
  stepKey: string;
  appOf: (workflow: string) => TestedApi | undefined;
  /** The fields of each event, by name, as the index of the branch reads them. */
  eventFields: ReadonlyMap<string, readonly SchemaField[]> | undefined;
  /** What was typed for each launch, and for each wait. */
  kept: Map<string, unknown>;
  onEmitted: () => void;
}

/**
 * The step chosen in the run, in the drawer: what it worked on, gave, or why it failed; and, while
 * it waits for an event, what emits it.
 */
function TestStep(props: TestStepProps) {
  const { t } = useTranslation("testMode");
  const { tested, runId, stepKey } = props;
  const run = useRun(tested.projectId, tested.environmentId, runId);
  const now = useEngineNow(run.data?.now);
  if (!run.data) {
    return <p className={PLACEHOLDER}>{t("runs.loadingOne")}</p>;
  }
  return (
    <div className="flex flex-col gap-6">
      <StepDetail
        key={runId}
        projectId={tested.projectId}
        environmentId={tested.environmentId}
        runId={runId}
        stepKey={stepKey}
        run={run.data}
        now={now}
      />
      <AwaitedEvent key={`${runId}:${stepKey}`} {...props} run={run.data} />
    </div>
  );
}

/**
 * « Émettre », on a step that waits for an event: only the events that start a workflow could be
 * emitted, and the test of a wait was its deadline alone (test of 2026-12-15, K24). Nothing on any
 * other step, nor on a run no app takes any more.
 */
function AwaitedEvent({
  tested,
  runId,
  stepKey,
  run,
  appOf,
  eventFields,
  kept,
  onEmitted,
}: TestStepProps & { run: AdminRun }) {
  const { t } = useTranslation("testMode");
  const summary = run.steps.find((candidate) => candidate.key === stepKey);
  // The step as `StepDetail` reads it: the same query, read once.
  const { step } = useStep({ ...tested, runId }, stepKey, summary, run.status);
  const { absent } = useRunVersion(tested, run);
  const api = appOf(run.workflow);
  const read = step.isPlaceholderData ? undefined : step.data;
  if (
    api === undefined ||
    absent ||
    isFinal(run.status) ||
    summary?.status !== "pending" ||
    read?.event == null
  ) {
    return null;
  }
  const { event } = read;
  const fields = eventFields?.get(event) ?? [];
  return (
    <section aria-label={t("emit.action", { event })}>
      <JsonLaunch
        tested={tested}
        api={api}
        intro={<>{t("emit.awaited")}</>}
        label={t("emit.payload", { event })}
        description={t("emit.awaitedHint")}
        start={{
          value: matching(exampleOfFields(fields), read.match ?? undefined),
          description:
            fields.length > 0 ? t("emit.awaitedExample", { event }) : t("emit.awaitedFilter"),
        }}
        kept={kept}
        keep={`${tested.environmentId}\u0000wait:${runId}:${stepKey}`}
        action={t("emit.action", { event })}
        send={(payload) => emit(tested, api, event, payload)}
        onLaunched={onEmitted}
      />
    </section>
  );
}
