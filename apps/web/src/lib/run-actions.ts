import type { EnvironmentProblem } from "@repo/schemas";
import type { QueryClient } from "@tanstack/react-query";

import type {
  EnvironmentHealth,
  EnvironmentPlan,
  ProjectEnvironmentsItem,
} from "#src/api/generated/api.schemas";
// The actions of the operator on the runs and the workflows (ADR 0028): what each does, which runs
// it applies to, which API of the environment receives it, what is confirmed first, and what a
// refusal says. The API of the tool relays them; this browser sends Local's itself.
import { i18n } from "#src/i18n/i18n";
import { isClientError, PROBLEM, problemOf, runStatus, statusOf } from "#src/lib/runs";

/** The revision of the admin API that serves the actions. */
export const ACTIONS_REVISION = 10;

export type RunAction = "pause" | "resume" | "cancel" | "retry" | "relaunch";
export type WorkflowAction = "cut" | "enable";
export type Action = RunAction | WorkflowAction;

/** What each action is called, what its dialog says it does, and what is said once it is done. */
export const ACTIONS: Record<Action, ReturnType<typeof about>> = {
  pause: about("pause"),
  resume: about("resume"),
  cancel: about("cancel", true),
  retry: about("retry"),
  relaunch: about("relaunch"),
  cut: about("cut", true),
  enable: about("enable"),
};

/** The words are read as they are used, in the language shown then. */
function about(action: Action, destructive = false) {
  return {
    destructive,
    get label() {
      return i18n.t(`run:actions.${action}.label`);
    },
    /** Its label once a first try failed. */
    get again() {
      return i18n.t(`run:actions.${action}.again`);
    },
    get does() {
      return i18n.t(`run:actions.${action}.does`);
    },
    get done() {
      return i18n.t(`run:actions.${action}.done`);
    },
    /** What the dialog asks, the name of the environment in it. */
    question: (name: string) => i18n.t(`run:actions.${action}.question`, { name }),
  };
}

/** The actions a run of this status takes, the first the one most often wanted. */
export function actionsOf(status: string): RunAction[] {
  switch (status) {
    case "pending":
    case "running":
    case "sleeping":
    case "waiting":
      return ["pause", "cancel"];
    case "paused":
      return ["resume", "cancel"];
    case "blocked":
      return ["cancel"];
    case "failed":
      return ["retry", "relaunch"];
    case "completed":
    case "cancelled":
      return ["relaunch"];
    default:
      return [];
  }
}

/**
 * What is asked before an action (ADR 0028): the name of a protected environment typed, for any
 * action; elsewhere a confirmation for those that stop something, none for the others.
 */
export function confirmationOf(
  action: Action,
  environment: Pick<ProjectEnvironmentsItem, "protected">,
): "named" | "simple" | "none" {
  if (environment.protected) {
    return "named";
  }
  // A relaunch does again what the run did, its effects with it (J38).
  return action === "cancel" || action === "cut" || action === "relaunch" ? "simple" : "none";
}

/** The API of the environment whose code has `workflow`, as each describes what it runs. */
export function actingApplication(plan: EnvironmentPlan | undefined, workflow: string) {
  return plan?.applications.find((application) =>
    application.plan?.workflows.some((described) => described.slug === workflow),
  )?.applicationId;
}

/** Whether an API serves the actions; undefined while its revision is not known. */
export function servesActions(health: EnvironmentHealth | undefined, applicationId: string) {
  const revision = health?.applications.find(
    (application) => application.applicationId === applicationId,
  )?.revision;
  return revision === undefined || revision === null ? undefined : revision >= ACTIONS_REVISION;
}

/** A run paused or cancelled whose step in flight finishes: its worker still holds its lease. */
export function stillStopping(
  run: { status: string; leaseOwner?: string | null; leaseUntil?: string | null },
  now: number,
) {
  return (
    (run.status === "paused" || run.status === "cancelled") &&
    Boolean(run.leaseOwner) &&
    typeof run.leaseUntil === "string" &&
    Date.parse(run.leaseUntil) > now
  );
}

/**
 * Reads again what an action changes in an environment: the run, the lists of runs, the workflows
 * and the health. All of the environment's reads: what is not on the page is not asked.
 */
export function rereadAfterAction(
  queryClient: QueryClient,
  ids: { projectId: string; environmentId: string },
) {
  const prefix = `/projects/${ids.projectId}/environments/${ids.environmentId}/`;
  return queryClient.invalidateQueries({
    predicate: (query) =>
      typeof query.queryKey[0] === "string" && query.queryKey[0].includes(prefix),
  });
}

/** What the project said of a refusal, as the tool or the browser's relay gave it. */
function messageOf(error: unknown) {
  const message = (error as { info?: { message?: unknown } } | null)?.info?.message;
  return Array.isArray(message) ? message.join(" ; ") : typeof message === "string" ? message : "";
}

/** A status the engine names, as the console names it: « Terminé ». */
const named = (status: string) => i18n.t("run:refused.status", { status: runStatus(status).label });

/** The refusals of the engine (revision 10), in the language shown. */
const REFUSALS: [RegExp, (match: RegExpExecArray, app: string) => string][] = [
  [
    /^The run is (\w+): it cannot be cancelled$/,
    ([, status]) => i18n.t("run:refused.notCancelled", { status: named(status!) }),
  ],
  [
    /^The run is (\w+): it cannot be paused$/,
    ([, status]) => i18n.t("run:refused.notPausable", { status: named(status!) }),
  ],
  [
    /^The run is (\w+), not paused$/,
    ([, status]) => i18n.t("run:refused.notPaused", { status: named(status!) }),
  ],
  [
    /^The run is (\w+): only a failed run is retried$/,
    ([, status]) => i18n.t("run:refused.notFailed", { status: named(status!) }),
  ],
  [
    /^This app no longer has the code of version (\d+) of (.+): relaunch the run$/,
    ([, version, slug], app) => i18n.t("run:refused.versionGone", { app, version, slug }),
  ],
  [/^The run handled its failure/, () => i18n.t("run:refused.handled")],
  [/^The workflow (.+) is disabled$/, ([, slug]) => i18n.t("run:refused.disabled", { slug })],
  [
    /^(.+) runs in the requests of its route, and is not disabled/,
    ([, slug]) => i18n.t("run:refused.inRequest", { slug }),
  ],
  [
    /^(.+) now runs in the requests of its route/,
    ([, slug]) => i18n.t("run:refused.nowInRequest", { slug }),
  ],
  [
    /^No run of a workflow of this app with this id$/,
    (_match, app) => i18n.t("run:refused.noRun", { app }),
  ],
  [
    /^This app runs no workflow (.+)$/,
    ([, slug], app) => i18n.t("run:refused.noWorkflow", { app, slug }),
  ],
];

/** What stops an action before the app acts on it: the app never got it, or refused it unread. */
const BEFORE_ACTING = new Set<EnvironmentProblem>([
  "refused",
  "closed",
  "outdated",
  "blocked",
  "mismatch",
]);

/**
 * Whether a failed action may have been made all the same, so that it is never offered again: a
 * relaunch may have created its run before what went wrong (no answer, an answer the tool could
 * not read, a failure after it), and sent again it would create a second. Only a refusal before
 * the app acts (a 4xx, a key refused, another app) is sure to have made nothing. The other
 * actions do nothing more the second time (a run already paused, cancelled or retried is refused
 * with why).
 */
export function mayHaveBeenMade(action: Action, error: unknown) {
  if (action !== "relaunch" || isClientError(error)) return false;
  const problem = problemOf(error);
  return problem === undefined || !BEFORE_ACTING.has(problem);
}

/**
 * A refusal that says the run is no longer in a state for the action, as the engine words it (a run
 * that failed is not cancelled, a run not paused is not resumed): sending it again would be
 * refused again (test of 2026-12-13, J30).
 */
export function noLongerApplies(error: unknown) {
  return (
    statusOf(error) === 409 &&
    /^The run is \w+(?:: it cannot be (?:cancelled|paused)|, not paused|: only a failed run is retried)$/.test(
      messageOf(error),
    )
  );
}

/**
 * A refusal of « Réessayer » that only a relaunch gets past: the run undid its steps, or the code of
 * its version is gone. Sent again, the retry would be refused again (test of 2026-12-16).
 */
export function wantsRelaunch(error: unknown) {
  return (
    statusOf(error) === 409 &&
    /^The run handled its failure|^This app no longer has the code of version /.test(
      messageOf(error),
    )
  );
}

/** What a failed action says: what the project or the tool said of it. */
export function actionFailure(
  error: unknown,
  app: { name: string; url?: string | undefined },
  environment: Pick<ProjectEnvironmentsItem, "name" | "readByBrowser">,
) {
  const status = statusOf(error);
  const said = messageOf(error);
  const { name } = app;
  if (status === 400) {
    return said === ""
      ? i18n.t("run:refused.refuses", { app: name })
      : i18n.t("run:refused.refusesWhy", { app: name, said });
  }
  if (status === 404 && said.startsWith("No API of this id")) {
    return i18n.t("run:refused.notDeployed", { app: name, name: environment.name });
  }
  for (const [pattern, text] of REFUSALS) {
    const match = pattern.exec(said);
    if (match) {
      return text(match, app.name);
    }
  }
  if (status === 404 || status === 409) {
    return said === ""
      ? i18n.t("run:refused.answered", { app: name, status })
      : i18n.t("run:refused.answeredWhy", { app: name, status, said });
  }
  const problem = problemOf(error);
  if (problem === "outdated") {
    return i18n.t("run:refused.outdated", { app: name, revision: ACTIONS_REVISION });
  }
  if (problem === "refused" && environment.readByBrowser) {
    return i18n.t("run:refused.key", { app: name });
  }
  if (problem === "unreachable") {
    return environment.readByBrowser && app.url
      ? i18n.t("run:refused.localDown", { app: name, url: app.url })
      : i18n.t("run:refused.down", { app: name, name: environment.name });
  }
  return problem ? `${PROBLEM[problem]}.` : i18n.t("run:refused.unknown");
}
