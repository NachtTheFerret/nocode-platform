import {
  type AdminRun,
  type EnvironmentProblem,
  FINAL_STATUSES,
  type RunStatus,
  type StepRole,
} from "@repo/schemas";

import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { causeWords } from "#src/lib/error-causes";
import { plural, shortId } from "#src/lib/format";
import { absolute, ago, fromNow } from "#src/lib/time";

// The words of the runs, in French, in one place: the statuses, the problems of an environment,
// why a run is where it is.

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

/**
 * `record[key]` when the record has it as its own: a string from the API (a step status is any
 * string) never reaches a member of every object, `constructor` or `__proto__`.
 */
export function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export const RUN_STATUS: Record<RunStatus, { label: string; tone: Tone }> = {
  pending: { label: "En file", tone: "neutral" },
  running: { label: "En cours", tone: "info" },
  sleeping: { label: "En sommeil", tone: "neutral" },
  waiting: { label: "Attend un événement", tone: "warning" },
  paused: { label: "En pause", tone: "warning" },
  blocked: { label: "Bloqué · version absente", tone: "danger" },
  completed: { label: "Terminé", tone: "success" },
  failed: { label: "Échoué", tone: "danger" },
  cancelled: { label: "Annulé", tone: "neutral" },
};

/** A status the engine adds one day reads as itself, rather than breaking the page. */
export function runStatus(status: string): { label: string; tone: Tone } {
  return own(RUN_STATUS, status) ?? { label: status, tone: "neutral" };
}

const STEP_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "En attente", tone: "neutral" },
  running: { label: "En cours", tone: "info" },
  completed: { label: "Fait", tone: "success" },
  failed: { label: "Échoué", tone: "danger" },
  skipped: { label: "Ignoré", tone: "neutral" },
};

/** The status of a step: any string the project sends, read as itself when it is not known. */
export function stepStatus(status: string): { label: string; tone: Tone } {
  return own(STEP_STATUS, status) ?? { label: status, tone: "neutral" };
}

/** A run that will not move any more: completed, failed or cancelled. */
export function isFinal(status: string) {
  return FINAL_STATUSES.includes(status as RunStatus);
}

/** A step that has not ended yet: queued, or running. */
export function isMoving(status: string) {
  return status === "pending" || status === "running";
}

/** What a row of the journal stands for: compensations and emissions are rows too. */
export const STEP_ROLE: Record<StepRole, string> = {
  step: "Étape",
  sleep: "Sommeil",
  wait: "Attente d'un événement",
  emit: "Émission",
  undo: "Compensation",
};

/** The role of a step, as the project says it, or as its key and kind say it before revision 1. */
export function roleOf(step: { key: string; kind: string; role?: StepRole | undefined }): StepRole {
  if (step.role) {
    return step.role;
  }
  if (step.key.startsWith("undo:")) {
    return "undo";
  }
  if (step.kind === "sleep" || step.kind === "wait") {
    return step.kind;
  }
  return /(?:^|\.)emit:.+#\d+$/.test(step.key) ? "emit" : "step";
}

const PROBLEMS = [
  "unreachable",
  "refused",
  "closed",
  "incompatible",
  "failed",
  "outdated",
  "blocked",
  "mismatch",
] as const satisfies EnvironmentProblem[];

export const PROBLEM: Record<EnvironmentProblem, string> = wordsOf(PROBLEMS, (problem) =>
  i18n.t(`environments:problem.${problem}`),
);

/**
 * The same in a word or two, where a line has no room for more: under the name of an environment
 * in the sidebar of a touch screen, which has no tooltip for the rest.
 */
export const PROBLEM_SHORT: Record<EnvironmentProblem, string> = wordsOf(PROBLEMS, (problem) =>
  i18n.t(`environments:problemShort.${problem}`),
);

/** A run the environment does not have (404), on its page and in the side pane. */
export const NO_SUCH_RUN = "Cet environnement n'a pas de run avec cet identifiant.";

/** A run kept as it was when it could not be read again, on its page and in the side pane. */
export const STALE_RUN = "Le run n'a pas pu être relu : il est montré tel qu'il était.";

/** A run whose journal has no row yet, in its timeline and in the side pane. */
export const NO_STEPS_YET = "Aucune étape pour l'instant.";

/** The problem of an environment, when the platform answered 502 for it. */
export function problemOf(error: unknown): EnvironmentProblem | undefined {
  const failure = error as { status?: number; info?: { problem?: EnvironmentProblem } } | null;
  return failure?.status === 502 ? failure.info?.problem : undefined;
}

/** What a failed read of an environment shows: its problem, or the failure of the platform. */
export function failureOf(error: unknown) {
  const problem = problemOf(error);
  return problem ? PROBLEM[problem] : "L'outil n'a pas pu lire cet environnement.";
}

/**
 * The HTTP status of a failed read. The generated hooks type their error as unknown here: the
 * `retry` of these queries takes any error, and the hooks infer their error type from it.
 */
export function statusOf(error: unknown) {
  return (error as { status?: number } | null)?.status;
}

/** A 4xx: the platform refused the request itself (a run it does not have, a malformed id). */
export function isClientError(error: unknown) {
  const status = statusOf(error);
  return typeof status === "number" && status >= 400 && status < 500;
}

/**
 * What a retry would only get again shows at once: a request the platform refused (4xx), or an
 * environment that refuses the key. No answer, and a failure of the platform, are retried.
 */
export function retryUnlessEnvironment(failureCount: number, error: unknown) {
  return problemOf(error) === undefined && !isClientError(error) && failureCount < 3;
}

/** The worker of a lease, which the engine writes `<worker>:<claim>`. */
function workerOf(leaseOwner: string) {
  return leaseOwner.replace(/:[^:]*$/, "");
}

/**
 * The tries of a step before the retries of its run, the oldest first: a retry deletes the step it
 * starts again, and keeps it as it was on the run (revision 16, test of 2026-12-13, J31).
 */
export function triesBefore(run: Pick<AdminRun, "retries">, key: string) {
  return (run.retries ?? []).flatMap(({ at, steps }) =>
    steps.filter((step) => step.key === key).map((step) => ({ ...step, retriedAt: at })),
  );
}

type TimedStep = Pick<AdminRun["steps"][number], "kind" | "wakeAt" | "finishedAt">;

/**
 * When a step ended, as its duration counts it. A sleep ends at its wake: a run held past it
 * (paused, or taken late) went on later, but the sleep was as long as its code says (test of
 * 2026-12-13, J28). Null for a step not finished.
 */
export function stepEnd(step: TimedStep) {
  return step.kind === "sleep" &&
    step.finishedAt &&
    step.wakeAt &&
    Date.parse(step.wakeAt) < Date.parse(step.finishedAt)
    ? step.wakeAt
    : step.finishedAt;
}

/** How long after the wake of a finished sleep its run went on: nothing under a second. */
export function heldAfterWake(step: TimedStep) {
  const end = stepEnd(step);
  if (step.kind !== "sleep" || !end || !step.finishedAt) {
    return undefined;
  }
  const held = Date.parse(step.finishedAt) - Date.parse(end);
  return held >= 1000 ? held : undefined;
}

/**
 * Where a failed run failed and why: its last failed step, and that step's message or else the
 * run's. Either may be missing: a run can fail outside its steps, an error can have no message.
 */
export function failureIn(run: Pick<AdminRun, "steps" | "error">) {
  const step = run.steps.findLast((candidate) => candidate.status === "failed");
  const recorded = run.error as { message?: string } | null;
  const message: string | undefined = step?.error?.message ?? recorded?.message ?? undefined;
  // Why it came, from the causes of the run's error: those of the step's, which it gives again.
  const cause =
    message !== undefined && recorded?.message === message ? causeWords(recorded) : undefined;
  return { step, message, cause };
}

/**
 * Why a run whose workflow runs one at a time waits for its turn (revision 18, K19): behind which
 * run, or a request. One paused or blocked keeps its turn until somebody acts: a warning then.
 */
function turnWords({ value, behind }: NonNullable<AdminRun["turn"]>): { tone: Tone; text: string } {
  const who = behind
    ? `le run ${shortId(behind.id)}, pas encore fini (${runStatus(behind.status).label.toLowerCase()})`
    : "une demande en cours";
  // A long value is known by its hash, which says nothing to a reader.
  const said = value.startsWith("sha256:") ? "" : ` (${value})`;
  return {
    tone: behind?.status === "paused" || behind?.status === "blocked" ? "warning" : "neutral",
    text:
      value === ""
        ? `Attend son tour : les runs de ce workflow vont un par un, et ${who}, passe avant lui.`
        : `Attend son tour derrière ${who} : les runs de même valeur${said} vont un par un.`,
  };
}

/**
 * Why a run that is not finished is where it is, from what the admin API returns: the first thing
 * an operator looks for. `now` is the clock of Postgres when it can be had, which every delay
 * follows. `absentIn` names the environment whose code has lost the version of the run: whatever
 * it waits for, it goes no further. Null for a run that completed.
 */
export function diagnosis(
  run: AdminRun,
  now = Date.now(),
  timeZone: "local" | "utc" = "local",
  absentIn?: string,
): { tone: Tone; text: string } | null {
  if (absentIn !== undefined && !isFinal(run.status) && run.status !== "blocked") {
    return {
      tone: "danger",
      text: `Le code de la v${run.version} n'est plus dans ${absentIn} : ce run ne peut plus avancer. Il repart seul quand ce code y revient ; sinon, annulez-le.`,
    };
  }
  const open = [...run.steps]
    .reverse()
    .find((step) => !["completed", "skipped"].includes(step.status));
  const at = (iso: string) => absolute(iso, timeZone);
  const late = (iso: string | null) => iso !== null && Date.parse(iso) < now - 5000;
  switch (run.status) {
    case "pending":
      if (run.turn) return turnWords(run.turn);
      return late(run.wakeAt)
        ? {
            tone: "warning",
            text: `Dû ${ago(run.wakeAt, now)} et pas encore pris : aucun worker de son application ne tourne, ou le réveil s'est perdu (le rattrapage le reprend chaque seconde).`,
          }
        : { tone: "neutral", text: "En file : un worker va le prendre." };
    case "running": {
      const where = open
        ? ` à l'étape ${open.key}${open.attempts > 1 ? `, essai ${open.attempts}` : ""}`
        : "";
      const owner = run.leaseOwner ? ` par ${workerOf(run.leaseOwner)}` : "";
      if (run.leaseUntil && Date.parse(run.leaseUntil) < now) {
        return {
          tone: "warning",
          text: `Pris${owner}${where}, mais son bail a expiré ${ago(run.leaseUntil, now)} : un autre worker va le reprendre.`,
        };
      }
      return {
        tone: "info",
        text: `En cours${owner}${where}${run.leaseUntil ? ` ; bail jusqu'à ${at(run.leaseUntil)}` : ""}.`,
      };
    }
    case "sleeping":
      // A step that failed and is tried again later: the run sleeps until then, but it is not a
      // step « Dormir » (test of 2026-12-13, J31).
      if (open?.kind === "step" && open.status === "pending" && open.attempts > 0) {
        const next = open.attempts + 1;
        if (late(run.wakeAt)) {
          return {
            tone: "warning",
            text: `Son essai ${next} de l'étape ${open.key} aurait dû partir ${ago(run.wakeAt!, now)} : réveil en retard.`,
          };
        }
        const why = open.error?.message;
        return {
          tone: "neutral",
          text: `Prochain essai de l'étape ${open.key}${run.wakeAt ? ` ${fromNow(run.wakeAt, now)} (essai ${next}, à ${at(run.wakeAt)})` : ` (essai ${next})`} : l'essai ${open.attempts} a échoué${why ? `, ${why}` : ""}.`,
        };
      }
      return late(run.wakeAt)
        ? {
            tone: "warning",
            text: `Aurait dû se réveiller ${ago(run.wakeAt, now)} : réveil en retard.`,
          }
        : {
            tone: "neutral",
            text: `Dort${open ? ` (étape ${open.key})` : ""} jusqu'au ${run.wakeAt ? `${at(run.wakeAt)}, ${fromNow(run.wakeAt, now)}` : "—"}.`,
          };
    case "waiting":
      return {
        tone: "warning",
        text: `Attend un événement${open ? ` (étape ${open.key})` : ""}${run.wakeAt ? ` ; abandonne le ${at(run.wakeAt)}, ${fromNow(run.wakeAt, now)}, et continue alors avec null` : ""}.`,
      };
    case "paused":
      return { tone: "warning", text: "En pause : il continue quand on le reprend." };
    case "blocked":
      return {
        tone: "danger",
        text: `Bloqué : la version ${run.version} de ce workflow n'est dans le code d'aucune instance en marche. Il repart seul quand une instance qui la garde démarre ; sinon, annulez-le.`,
      };
    case "failed": {
      const { step: failed, message: said = "sans message", cause } = failureIn(run);
      // Drizzle names the statement, which says nothing of why: what Postgres said is enough (J37).
      const message = cause
        ? said.startsWith("Failed query:")
          ? cause
          : `${said} — ${cause}`
        : said;
      return {
        tone: "danger",
        text: failed
          ? `Échoué à l'étape ${failed.key} après ${failed.attempts} ${plural(failed.attempts, "essai")} : ${message}`
          : `Échoué : ${message}`,
      };
    }
    case "cancelled":
      return {
        tone: "neutral",
        text: `Annulé${(run.error as { message?: string } | null)?.message ? ` : ${(run.error as { message: string }).message}` : "."}`,
      };
    default:
      return null;
  }
}
