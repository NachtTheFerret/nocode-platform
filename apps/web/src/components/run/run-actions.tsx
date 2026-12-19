import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, Pause, Play, Power, RotateCcw, Square, Undo2 } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import {
  cancelRun,
  pauseRun,
  relaunchRun,
  resumeRun,
  retryRun,
  setWorkflowEnabled,
  useReadEnvironmentPlan,
} from "#src/api/generated/api";
import type { Project, ProjectEnvironmentsItem } from "#src/api/generated/api.schemas";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { TypeAllHint } from "#src/components/type-all-hint";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { i18n } from "#src/i18n/i18n";
import { announce } from "#src/lib/announce";
import { shortId } from "#src/lib/format";
import type { EnvironmentPlace } from "#src/lib/links";
import {
  ACTIONS,
  ACTIONS_REVISION,
  type Action,
  actingApplication,
  actionFailure,
  mayHaveBeenMade,
  noLongerApplies,
  actionsOf,
  confirmationOf,
  rereadAfterAction,
  servesActions,
  stillStopping,
  wantsRelaunch,
} from "#src/lib/run-actions";
import { problemOf } from "#src/lib/runs";

/** What an action is about: a run of a workflow, or the workflow itself. */
export interface ActionTarget {
  workflow: string;
  runId?: string;
}

/** The icon of each action, the same in the buttons of a run and in the menu of a row. */
export const ACTION_ICONS: Record<Action, typeof Pause> = {
  pause: Pause,
  resume: Play,
  cancel: Square,
  retry: RotateCcw,
  relaunch: Undo2,
  cut: Ban,
  enable: Power,
};

/** How to type a name exactly: with its capitals, said, since the test is case-sensitive. */
function typeHint(name: string) {
  const capitals = name.match(/\p{Lu}/gu)?.length ?? 0;
  return capitals === 0
    ? i18n.t("run:confirm.type", { name })
    : i18n.t("run:confirm.typeCapitals", { name, count: capitals });
}

/** The red of a destructive button on a dialog, lighter in the dark theme (as for a deletion). */
const onDialog = "dark:bg-destructive/15 dark:hover:bg-destructive/25";

interface Asked {
  action: Action;
  target: ActionTarget;
  applicationId: string;
  /** Why the last try failed: a dialog that opened without asking shows it. */
  failure?: string;
  /** The last try may have been made: it is not offered again. */
  final?: boolean;
  /** The run is no longer in a state for it: nothing to send again, the dialog only closes. */
  moot?: boolean;
  /** It would be refused again, and a relaunch would not: that is what is offered. */
  relaunch?: boolean;
}

/**
 * The actions of the operator on the runs and the workflows of an environment (ADR 0028), for a
 * page: which API receives each, whether that API serves them yet, and a dialog that asks first
 * where it must (the name of a protected environment typed, or a plain confirmation for what stops
 * something on Local and Dev). An action that asks nothing is sent at once; if it fails, the dialog
 * opens with why, and offers to send it again.
 */
export function useOperatorActions({
  ids,
  project,
  environment,
  onDone,
}: {
  ids: EnvironmentPlace;
  project: Pick<Project, "applications">;
  environment: Pick<ProjectEnvironmentsItem, "name" | "protected" | "readByBrowser"> & {
    deployments: { applicationId: string; url: string }[];
  };
  /** Once an action is done: a relaunch gives the id of its new run. */
  onDone?: (action: Action, target: ActionTarget, newRunId?: string) => void;
}) {
  const queryClient = useQueryClient();
  const health = useEnvironmentHealth(ids);
  const plan = useReadEnvironmentPlan(ids.projectId, ids.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const [asked, setAsked] = useState<Asked>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const applicationOf = (workflow: string) => {
    const id = actingApplication(plan.data, workflow);
    const application = project.applications.find((item) => item.id === id);
    if (!id || !application) {
      return undefined;
    }
    const url = environment.deployments.find((item) => item.applicationId === id)?.url;
    return { id, name: application.name, url, serves: servesActions(health.data, id) };
  };

  const send = async ({ action, target, applicationId }: Asked) => {
    const at = [ids.projectId, ids.environmentId, applicationId] as const;
    const run = target.runId ?? "";
    switch (action) {
      case "pause":
        await pauseRun(...at, run);
        return undefined;
      case "resume":
        await resumeRun(...at, run);
        return undefined;
      case "cancel":
        await cancelRun(...at, run);
        return undefined;
      case "retry":
        await retryRun(...at, run);
        return undefined;
      case "relaunch":
        return (await relaunchRun(...at, run)).id;
      case "cut":
      case "enable":
        await setWorkflowEnabled(...at, encodeURIComponent(target.workflow), {
          enabled: action === "enable",
        });
        return undefined;
    }
  };

  const run = async (next: Asked) => {
    setBusy(true);
    try {
      const created = await send(next);
      setOpen(false);
      announce(ACTIONS[next.action].done);
      onDone?.(next.action, next.target, created);
    } catch (error) {
      const application = project.applications.find((item) => item.id === next.applicationId);
      const url = environment.deployments.find(
        (item) => item.applicationId === next.applicationId,
      )?.url;
      const final = mayHaveBeenMade(next.action, error);
      const moot = noLongerApplies(error);
      const name = application?.name ?? i18n.t("run:confirm.theApi");
      setAsked({
        ...next,
        failure: final
          ? i18n.t(
              problemOf(error) === "unreachable"
                ? "run:confirm.maybeNoAnswer"
                : "run:confirm.maybeUnconfirmed",
              { name },
            )
          : actionFailure(error, { name, url }, environment),
        final,
        moot,
        relaunch: wantsRelaunch(error),
      });
      setOpen(true);
    } finally {
      setBusy(false);
      void rereadAfterAction(queryClient, ids);
    }
  };

  /** Asks first where it must, then sends `action`; nothing for a workflow no API runs. */
  const start = (action: Action, target: ActionTarget) => {
    const application = applicationOf(target.workflow);
    if (!application || busy) {
      return;
    }
    const next = { action, target, applicationId: application.id };
    if (confirmationOf(action, environment) === "none") {
      void run(next);
      return;
    }
    setAsked(next);
    setOpen(true);
  };

  const dialog = asked && (
    <ActionDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
        }
      }}
      asked={asked}
      environment={environment}
      named={confirmationOf(asked.action, environment) === "named"}
      busy={busy}
      onConfirm={() => {
        // Asked first, as anywhere else: it does again what the run did.
        if (asked.relaunch) start("relaunch", asked.target);
        else void run({ ...asked, failure: undefined, final: undefined, moot: undefined });
      }}
    />
  );

  // An API older than revision 10 may not describe what it runs (before revision 2), and serves no
  // action: what a workflow no API claims needs first.
  const older = health.data?.applications.find(
    (application) => application.revision !== null && application.revision < ACTIONS_REVISION,
  );

  return {
    /** The API that receives the actions on `workflow`, and whether it serves them. */
    applicationOf,
    /** Whether the plan and the health are read: before, no API is known to run a workflow. */
    planned: plan.data !== undefined && health.data !== undefined,
    /** An API of the environment that serves no action yet, by its name. */
    older: project.applications.find((item) => item.id === older?.applicationId)?.name,
    busy,
    start,
    dialog,
  };
}

export type OperatorActions = ReturnType<typeof useOperatorActions>;

function ActionDialog({
  open,
  onOpenChange,
  asked,
  environment,
  named,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  asked: Asked;
  environment: Pick<ProjectEnvironmentsItem, "name">;
  named: boolean;
  busy: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation(["run", "common"]);
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTyped("");
    }
  }
  const { action, target, failure, final, moot, relaunch } = asked;
  const about = ACTIONS[action];
  // Nothing to confirm for an action that is not offered again.
  const asking = named && !final && !moot && !relaunch;
  const exact = !asking || typed === environment.name;
  return (
    <DialogShell
      alert={about.destructive}
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-[27.5rem] p-5"
      initialFocus={named ? field : undefined}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          // The dialog is in a portal, but React bubbles its events through the tree.
          event.stopPropagation();
          if (exact && !busy) {
            onConfirm();
          }
        }}
      >
        <div className="flex flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">
            {about.question(environment.name)}
          </Dialog.Title>
          <p className="font-mono text-xs text-muted-foreground">
            {target.workflow}
            {target.runId && t("confirm.ofRun", { id: shortId(target.runId) })}
          </p>
        </div>
        <Dialog.Description className="text-sm">{about.does}</Dialog.Description>
        {asking && (
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>
              {/* One run of text: the label lays its children out as flex items. */}
              <span>
                <Trans
                  t={t}
                  i18nKey="confirm.typeName"
                  values={{ name: environment.name }}
                  components={{ strong: <strong className="font-semibold" /> }}
                />
              </span>
            </FieldLabel>
            <Input
              ref={field}
              id={`${id}-name`}
              value={typed}
              autoComplete="off"
              spellCheck={false}
              aria-describedby={`${id}-hint`}
              onChange={(event) => setTyped(event.target.value)}
            />
            <FieldDescription id={`${id}-hint`}>{typeHint(environment.name)}</FieldDescription>
          </Field>
        )}
        {failure !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
          {moot ? (
            // Its page shows the run as it is now, read again: nothing is left to do here.
            <Dialog.Close render={<Button />} disabled={busy}>
              {t("common:actions.close")}
            </Dialog.Close>
          ) : (
            <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
              {t("confirm.back")}
            </Dialog.Close>
          )}
          {!final && !moot && (
            <Button
              type="submit"
              variant={about.destructive ? "destructive" : "default"}
              className={about.destructive ? onDialog : undefined}
              disabled={!exact || busy}
            >
              {relaunch
                ? ACTIONS.relaunch.label
                : failure === undefined
                  ? about.label
                  : about.again}
            </Button>
          )}
        </div>
        {asking && <TypeAllHint done={exact}>{t("confirm.whenTyped")}</TypeAllHint>}
      </form>
    </DialogShell>
  );
}

/**
 * Why the actions of a workflow are not offered, once the plan is read: no API says it runs it,
 * or the one that does is older than revision 10. Nothing while it is not known.
 */
export function ActionsUnavailable({
  operator,
  workflow,
  environment,
}: {
  operator: OperatorActions;
  workflow: string;
  environment: Pick<ProjectEnvironmentsItem, "name">;
}): ReactNode {
  const { t } = useTranslation("run");
  if (!operator.planned) {
    return null;
  }
  const application = operator.applicationOf(workflow);
  const older = application
    ? application.serves === false
      ? application.name
      : undefined
    : operator.older;
  if (older !== undefined) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("unavailable.outdated", { name: older, revision: ACTIONS_REVISION })}
      </p>
    );
  }
  if (!application) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("unavailable.noApi", { name: environment.name, workflow })}
      </p>
    );
  }
  return null;
}

/** Whether the actions of `workflow` can be sent: its API known, and serving them. */
export function actionable(operator: OperatorActions, workflow: string) {
  const application = operator.applicationOf(workflow);
  return application !== undefined && application.serves !== false;
}

/**
 * The actions a run takes now, as buttons: the first of them as the page's main one, cancelling in
 * red. None while its API is not known, or does not serve them.
 */
export function RunActionButtons({
  operator,
  run,
}: {
  operator: OperatorActions;
  run: { id: string; workflow: string; status: string };
}) {
  if (!actionable(operator, run.workflow)) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {actionsOf(run.status).map((action) => {
        const Icon = ACTION_ICONS[action];
        return (
          <Button
            key={action}
            size="sm"
            variant={ACTIONS[action].destructive ? "destructive" : "outline"}
            disabled={operator.busy}
            onClick={() => operator.start(action, { workflow: run.workflow, runId: run.id })}
          >
            <Icon aria-hidden data-icon="inline-start" />
            {ACTIONS[action].label}
          </Button>
        );
      })}
    </div>
  );
}

/** A run paused or cancelled whose step in flight still runs: it stops once that step is done. */
export function StoppingNotice({
  run,
  now,
}: {
  run: { status: string; leaseOwner?: string | null; leaseUntil?: string | null };
  now: number;
}) {
  const { t } = useTranslation("run");
  if (!stillStopping(run, now)) {
    return null;
  }
  return (
    <p role="status" className="text-sm text-status-waiting">
      {t("stopping")}
    </p>
  );
}

/**
 * « Couper » or « Réactiver » a durable workflow, as it is now: whether it takes new runs. Nothing
 * while its API is not known, or does not serve the actions.
 */
export function WorkflowSwitch({
  operator,
  workflow,
  enabled,
}: {
  operator: OperatorActions;
  workflow: string;
  enabled: boolean;
}) {
  if (!actionable(operator, workflow)) {
    return null;
  }
  const action = enabled ? "cut" : "enable";
  const Icon = ACTION_ICONS[action];
  return (
    <Button
      variant={enabled ? "destructive" : "outline"}
      disabled={operator.busy}
      onClick={() => operator.start(action, { workflow })}
    >
      <Icon aria-hidden data-icon="inline-start" />
      {ACTIONS[action].label}
    </Button>
  );
}
