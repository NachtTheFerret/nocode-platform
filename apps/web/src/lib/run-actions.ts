// The actions of the operator on the runs and the workflows (ADR 0028): what each does, which runs
// it applies to, which API of the environment receives it, what is confirmed first, and what a
// refusal says in French. The API of the tool relays them; this browser sends Local's itself.
import type { EnvironmentProblem } from "@repo/schemas";
import type { QueryClient } from "@tanstack/react-query";

import type {
  EnvironmentHealth,
  EnvironmentPlan,
  ProjectEnvironmentsItem,
} from "#src/api/generated/api.schemas";
import { isClientError, PROBLEM, problemOf, runStatus, statusOf } from "#src/lib/runs";

/** The revision of the admin API that serves the actions. */
export const ACTIONS_REVISION = 10;

export type RunAction = "pause" | "resume" | "cancel" | "retry" | "relaunch";
export type WorkflowAction = "cut" | "enable";
export type Action = RunAction | WorkflowAction;

/** What each action is called, what its dialog says it does, and what is said once it is done. */
export const ACTIONS: Record<
  Action,
  { label: string; question: string; does: string; done: string; destructive: boolean }
> = {
  pause: {
    label: "Mettre en pause",
    question: "Mettre ce run en pause",
    does: "Le run s'arrête avant sa prochaine étape, jusqu'à ce que vous le repreniez. Une étape en cours finit d'abord.",
    done: "Run mis en pause",
    destructive: false,
  },
  resume: {
    label: "Reprendre",
    question: "Reprendre ce run",
    does: "Le run reprend où il s'était arrêté : un sommeil jusqu'à son heure, une attente avec les émissions venues pendant la pause.",
    done: "Run repris",
    destructive: false,
  },
  cancel: {
    label: "Annuler le run",
    question: "Annuler ce run",
    does: "Le run s'arrête là. Rien n'est défait : ce que ses étapes ont fait reste fait. Une étape en cours finit d'abord.",
    done: "Run annulé",
    destructive: true,
  },
  retry: {
    label: "Réessayer",
    question: "Réessayer ce run",
    does: "Le run reprend à l'étape qui a échoué, avec toutes ses tentatives. Ses étapes réussies ne repassent pas.",
    done: "Run relancé depuis l'étape en échec",
    destructive: false,
  },
  relaunch: {
    label: "Relancer avec la même entrée",
    question: "Relancer ce run avec la même entrée",
    does: "Un nouveau run part, à la version courante du workflow, avec l'entrée de celui-ci : ses étapes refont ce qu'elles font, un e-mail ou un paiement compris. Celui-ci ne change pas.",
    done: "Nouveau run lancé",
    destructive: false,
  },
  cut: {
    label: "Couper",
    question: "Couper ce workflow",
    does: "Il ne lance plus de run, ni sur une émission ni par un appel. Les émissions de la coupure ne seront pas rattrapées. Les runs déjà lancés continuent.",
    done: "Workflow coupé",
    destructive: true,
  },
  enable: {
    label: "Réactiver",
    question: "Réactiver ce workflow",
    does: "Il lance de nouveau des runs. Les émissions venues pendant la coupure ne lancent rien.",
    done: "Workflow réactivé",
    destructive: false,
  },
};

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
const named = (status: string) => `« ${runStatus(status).label} »`;

/** The refusals of the engine (revision 10), in French. */
const REFUSALS: [RegExp, (match: RegExpExecArray, app: string) => string][] = [
  [
    /^The run is (\w+): it cannot be cancelled$/,
    ([, status]) => `Ce run est ${named(status!)} : il ne s'annule plus.`,
  ],
  [
    /^The run is (\w+): it cannot be paused$/,
    ([, status]) => `Ce run est ${named(status!)} : il ne se met plus en pause.`,
  ],
  [
    /^The run is (\w+), not paused$/,
    ([, status]) => `Ce run est ${named(status!)}, pas en pause : il n'y a rien à reprendre.`,
  ],
  [
    /^The run is (\w+): only a failed run is retried$/,
    ([, status]) => `Seul un run échoué se réessaie ; celui-ci est ${named(status!)}.`,
  ],
  [
    /^This app no longer has the code of version (\d+) of (.+): relaunch the run$/,
    ([, version, slug], app) =>
      `${app} n'a plus le code de la version ${version} de ${slug} : relancez le run avec la même entrée.`,
  ],
  [
    /^The run handled its failure/,
    () =>
      "Ce run a déjà traité son échec (un catch, un finally ou une compensation a tourné) : le réessayer laisserait ses données à moitié défaites. Relancez-le avec la même entrée.",
  ],
  [
    /^The workflow (.+) is disabled$/,
    ([, slug]) => `${slug} est coupé : réactivez-le avant de le relancer.`,
  ],
  [
    /^(.+) runs in the requests of its route, and is not disabled/,
    ([, slug]) =>
      `${slug} tourne dans les requêtes de sa route : il ne se coupe pas, c'est sa route qu'on retire.`,
  ],
  [
    /^(.+) now runs in the requests of its route/,
    ([, slug]) =>
      `${slug} tourne maintenant dans les requêtes de sa route : appelez la route plutôt.`,
  ],
  [/^No run of a workflow of this app with this id$/, (_match, app) => `${app} n'a pas ce run.`],
  [/^This app runs no workflow (.+)$/, ([, slug], app) => `${app} ne fait pas tourner ${slug}.`],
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

/** What a failed action says, in French: what the project or the tool said of it. */
export function actionFailure(
  error: unknown,
  app: { name: string; url?: string | undefined },
  environment: Pick<ProjectEnvironmentsItem, "name" | "readByBrowser">,
) {
  const status = statusOf(error);
  const said = messageOf(error);
  if (status === 400) {
    return said === "" ? `${app.name} refuse cette action.` : `${app.name} refuse : ${said}`;
  }
  if (status === 404 && said.startsWith("No API of this id")) {
    return `${app.name} n'est pas déployée dans ${environment.name}.`;
  }
  for (const [pattern, text] of REFUSALS) {
    const match = pattern.exec(said);
    if (match) {
      return text(match, app.name);
    }
  }
  if (status === 404 || status === 409) {
    return said === ""
      ? `${app.name} a répondu ${status}.`
      : `${app.name} a répondu ${status} : ${said}`;
  }
  const problem = problemOf(error);
  if (problem === "outdated") {
    return `${app.name} n'a pas les actions sur les runs : mettez à jour le code de l'outil, dans les réglages du projet, pour avoir la révision ${ACTIONS_REVISION} de l'API d'administration.`;
  }
  if (problem === "refused" && environment.readByBrowser) {
    return `${app.name} refuse la clé de ce navigateur : reliez votre projet local de nouveau.`;
  }
  if (problem === "unreachable") {
    return environment.readByBrowser && app.url
      ? `${app.name} ne répond pas sur ${app.url} : lancez votre projet avec pnpm dev.`
      : `${app.name} ne répond pas dans ${environment.name}.`;
  }
  return problem ? `${PROBLEM[problem]}.` : "L'action n'a pas abouti. Réessayez.";
}
