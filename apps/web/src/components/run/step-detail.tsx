import { Tabs } from "@base-ui/react/tabs";
import { useMemo, useState } from "react";

import type { AdminRun, AdminRunStepsItem, AdminStep } from "#src/api/generated/api.schemas";
import { CodeView } from "#src/components/code-view";
import { CopyButton } from "#src/components/copy-button";
import { LongValue } from "#src/components/copy-button";
import { ErrorPanel } from "#src/components/error-panel";
import { Loading, QueryState } from "#src/components/load-state";
import { StepRoleIcon, StepStatusIcon } from "#src/components/status";
import { Time } from "#src/components/time";
import { TabList } from "#src/components/ui/page-tabs";
import { formatMs, plural } from "#src/lib/format";
import { usePreference } from "#src/lib/preferences";
import { useStep } from "#src/lib/run-queries";
import {
  heldAfterWake,
  isMoving,
  roleOf,
  STEP_ROLE,
  statusOf,
  stepEnd,
  stepStatus,
  triesBefore,
} from "#src/lib/runs";
import { absolute, duration } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** What stands in for blocks that are not there: a dashed box, as the step not chosen yet. */
export const PLACEHOLDER =
  "block rounded-lg border border-dashed p-4 text-sm text-muted-foreground";

/**
 * A step of the run, read whole: what it worked on, what it gave, how it failed, what it waits for.
 * It stays as the reader goes from step to step: the blocks of the step shown stay, dimmed, until
 * those of the next one come, and the page keeps its height instead of collapsing to a line.
 */
export function StepDetail({
  projectId,
  environmentId,
  runId,
  stepKey,
  run,
  now,
}: {
  projectId: string;
  environmentId: string;
  runId: string;
  stepKey: string;
  run: AdminRun;
  /** The clock of the engine, which the timeline measures with too. */
  now: number;
}) {
  const summary = useMemo(
    () => run.steps.find((candidate) => candidate.key === stepKey),
    [run.steps, stepKey],
  );
  const { step, moving } = useStep(
    { projectId, environmentId, runId },
    stepKey,
    summary,
    run.status,
  );
  const file = `${runId.slice(0, 8)}-${stepKey.replaceAll(/[^\w.-]+/g, "_")}`;
  // The tab of the values the reader picked: it holds from step to step, to read their outputs
  // one after the other. None picked, each step opens on its own (`StepValues`).
  const [value, setValue] = useState<StepValue>();
  // The blocks of the step read before, while this one loads.
  const previous = step.isPlaceholderData;
  const held = summary && heldAfterWake(summary);
  // Its tries before the retries of the run: the engine kept them as they were (J31).
  const before = useMemo(() => triesBefore(run, stepKey), [run, stepKey]);
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const all = (summary?.attempts ?? 0) + before.reduce((sum, tried) => sum + tried.attempts, 0);
  return (
    <section aria-labelledby="step" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {summary && <StepStatusIcon status={summary.status} live={moving} />}
          {summary && <StepRoleIcon step={summary} />}
          {/* Focusable: it takes the focus of a « Réessayer » that the step replaces. */}
          <h2
            id="step"
            tabIndex={-1}
            className="min-w-0 font-mono text-sm font-semibold break-all outline-none"
          >
            {stepKey}
          </h2>
          <CopyButton value={stepKey} label="Copier la clé de l'étape" />
        </span>
        {summary && (
          <span className="text-xs text-muted-foreground max-md:basis-full">
            {STEP_ROLE[roleOf(summary)]} · {stepStatus(summary.status).label} ·{" "}
            {duration(summary.startedAt, stepEnd(summary), now)}
            {summary.kind === "step" &&
              ` · ${summary.attempts} ${plural(summary.attempts, "essai")}${before.length > 0 ? ` (${all} en tout)` : ""}`}
          </span>
        )}
      </div>
      {before.length > 0 && (
        <ul className="space-y-0.5 text-xs text-muted-foreground">
          {before.map((tried) => (
            <li key={tried.retriedAt}>
              {`Avant la reprise du ${absolute(tried.retriedAt, timeZone)} : ${tried.attempts} ${plural(tried.attempts, "essai")}${tried.error?.message ? `, le dernier en échec : ${tried.error.message}` : ""}.`}
            </li>
          ))}
        </ul>
      )}
      {summary && held !== undefined && (
        <p className="text-xs text-muted-foreground">
          A dormi {duration(summary.startedAt, stepEnd(summary), now)} ; son run n'a continué que{" "}
          {formatMs(held)} après son réveil : il était en pause, ou aucun worker ne l'a pris à
          temps.
        </p>
      )}
      {summary && summary.attempts > 1 && summary.status === "completed" && (
        <p className="text-xs text-status-waiting">
          Réussie au {summary.attempts}ᵉ essai : le moteur ne garde pas les erreurs des essais
          précédents.
        </p>
      )}
      <div
        aria-busy={previous || undefined}
        // Dimmed only past a short wait: a step read in 50 ms never flickers.
        className={cn(
          "space-y-3 transition-opacity duration-base ease-move",
          previous && "opacity-60 delay-wait",
        )}
      >
        {step.isPending ? (
          // Its first read: blocks of the shape the step will have drawn invisible under the
          // loading line, as tall as what comes, which pushes nothing down (the values of the run).
          <div className="relative">
            <div className="absolute inset-x-0 top-0">
              <Loading>Chargement de l'étape…</Loading>
            </div>
            <div aria-hidden inert className="invisible space-y-3">
              <StepBlocks
                data={ghostOf(stepKey, summary)}
                file={file}
                value={value}
                onValue={setValue}
              />
            </div>
          </div>
        ) : (
          <QueryState
            query={step}
            missing={(error) =>
              statusOf(error) === 404 ? (
                <span className={PLACEHOLDER}>Ce run n'a pas d'étape avec cette clé.</span>
              ) : undefined
            }
          >
            {/* One step, one set of blocks: the folds and the selection of a step are its own. */}
            {(data) => (
              <StepBlocks key={data.key} data={data} file={file} value={value} onValue={setValue} />
            )}
          </QueryState>
        )}
      </div>
    </section>
  );
}

/** A value of a few lines, as most inputs and outputs of a step are. */
const GHOST_VALUE = { id: "…", details: { value: "…" } };

/** The stack of an error thrown by the code of a project, under the frames of the engine. */
const GHOST_STACK = [
  "Error: …",
  "    at step (apps/api/src/workflows/workflow.ts:1:1)",
  "    at executeStep (packages/workflow/src/runner.ts:1:1)",
  "    at async runStep (packages/workflow/src/runner.ts:1:1)",
  "    at async executeRun (packages/workflow/src/runner.ts:1:1)",
].join("\n");

/**
 * A step of the shape the run says it has, for the height of its blocks while it is read: what a
 * step of its role keeps (an input, an output once it ended well, the event of a wait), and its
 * error as the run gives it, with a stack.
 */
function ghostOf(key: string, summary: AdminRunStepsItem | undefined): AdminStep {
  const role = summary ? roleOf(summary) : "step";
  const works = role === "step" || role === "undo" || role === "emit";
  const failed = summary?.status === "failed";
  return {
    key,
    kind: summary?.kind ?? "step",
    status: summary?.status ?? "completed",
    attempts: summary?.attempts ?? 1,
    wakeAt: summary?.wakeAt ?? null,
    startedAt: summary?.startedAt ?? null,
    finishedAt: summary?.finishedAt ?? null,
    event: role === "wait" ? "event" : null,
    match: role === "wait" ? GHOST_VALUE : null,
    matchedOccurrenceId: null,
    input: works ? GHOST_VALUE : null,
    output: works && summary?.status === "completed" ? GHOST_VALUE : null,
    error: failed
      ? {
          name: summary.error?.name ?? "Error",
          message: summary.error?.message ?? "…",
          stack: GHOST_STACK,
        }
      : null,
  };
}

/** The value of a step shown: what it worked on, or what it gave. */
type StepValue = "input" | "output";

const VALUE_TABS = [
  { value: "input", label: "Entrée" },
  { value: "output", label: "Sortie" },
] as const satisfies readonly { value: StepValue; label: string }[];

/** A panel of a tab: not a stop of the keyboard when its value is, one when it only says why not. */
const PANEL = "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * What a step worked on and what it gave, one at a time under two tabs (lot 4 of the big test: one
 * under the other, they pushed its error out of sight). Until the reader picks one, a step opens on
 * what it gave once it gave it, else on what it worked on: a failed step on its input, a finished
 * one on its output.
 */
function StepValues({
  data,
  file,
  value,
  onValue,
}: {
  data: AdminStep;
  file: string;
  value: StepValue | undefined;
  onValue: (value: StepValue) => void;
}) {
  const shown = value ?? (data.output === null ? "input" : "output");
  return (
    <Tabs.Root value={shown} onValueChange={(next: StepValue) => onValue(next)}>
      <TabList label="Valeurs de l'étape" tabs={VALUE_TABS} className="mb-3" />
      <Tabs.Panel value="input" tabIndex={data.input === null ? 0 : -1} className={PANEL}>
        {data.input === null ? (
          <p className={PLACEHOLDER}>Le journal n'a pas gardé ce sur quoi elle a travaillé.</p>
        ) : (
          <CodeView
            value={data.input}
            title="Ce sur quoi elle a travaillé"
            filename={`${file}-input`}
          />
        )}
      </Tabs.Panel>
      <Tabs.Panel value="output" tabIndex={data.output === null ? 0 : -1} className={PANEL}>
        {data.output === null ? (
          <p className={PLACEHOLDER}>
            {isMoving(data.status)
              ? "Elle n'a encore rien rendu."
              : data.status === "failed"
                ? "Elle a échoué sans rien rendre."
                : "Elle n'a rien rendu."}
          </p>
        ) : (
          <CodeView value={data.output} title="Ce qu'elle a rendu" filename={`${file}-output`} />
        )}
      </Tabs.Panel>
    </Tabs.Root>
  );
}

function StepBlocks({
  data,
  file,
  value,
  onValue,
}: {
  data: AdminStep;
  file: string;
  value: StepValue | undefined;
  onValue: (value: StepValue) => void;
}) {
  const empty =
    !data.event &&
    data.match === null &&
    data.input === null &&
    data.output === null &&
    data.error === null;
  return (
    <>
      {data.event && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-lg border bg-card px-3 py-2.5 text-xs">
          <dt className="text-muted-foreground">Événement attendu</dt>
          <dd className="font-mono wrap-anywhere">{data.event}</dd>
          {isMoving(data.status) ? (
            <>
              <dt className="text-muted-foreground">Abandonne</dt>
              <dd>
                <Time value={data.wakeAt} mayBeAhead className="whitespace-normal" />
              </dd>
              <dt className="text-muted-foreground">Émission reçue</dt>
              <dd>pas encore</dd>
            </>
          ) : (
            <>
              {/* An ended wait keeps its deadline, which is no longer one. */}
              <dt className="text-muted-foreground">Émission reçue</dt>
              {data.matchedOccurrenceId ? (
                <dd className="min-w-0">
                  <LongValue
                    value={data.matchedOccurrenceId}
                    label="Copier l'identifiant de l'émission reçue"
                  />
                </dd>
              ) : (
                <dd>{data.status === "completed" ? "aucune : délai dépassé" : "aucune"}</dd>
              )}
            </>
          )}
        </dl>
      )}
      {data.match !== null && (
        <CodeView
          value={data.match}
          title="Ce que l'événement doit contenir"
          filename={`${file}-match`}
        />
      )}
      {(data.input !== null || data.output !== null) && (
        <StepValues data={data} file={file} value={value} onValue={onValue} />
      )}
      {data.error !== null && <ErrorPanel error={data.error} title="Son erreur" />}
      {empty && <p className={PLACEHOLDER}>Le journal n'a rien gardé d'autre de cette étape.</p>}
    </>
  );
}
