import {
  type AdminRun,
  type EnvironmentProblem,
  FAILED_DEPENDENCY,
  FINAL_STATUSES,
  type RunStatus,
  type StepRole,
} from "@repo/schemas";

import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { causeWords } from "#src/lib/error-causes";
import { shortId } from "#src/lib/format";
import { absolute, ago, fromNow } from "#src/lib/time";

// The words of the runs, in one place: the statuses, the problems of an environment,
// why a run is where it is.

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

/**
 * `record[key]` when the record has it as its own: a string from the API (a step status is any
 * string) never reaches a member of every object, `constructor` or `__proto__`.
 */
export function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

const RUN_TONE: Record<RunStatus, Tone> = {
  pending: "neutral",
  running: "info",
  sleeping: "neutral",
  waiting: "warning",
  paused: "warning",
  blocked: "danger",
  completed: "success",
  failed: "danger",
  cancelled: "neutral",
};

/** A status the engine adds one day reads as itself, rather than breaking the page. */
export function runStatus(status: string): { label: string; tone: Tone } {
  const tone = own(RUN_TONE, status);
  return tone
    ? { label: i18n.t(`runs:status.${status as RunStatus}`), tone }
    : { label: status, tone: "neutral" };
}

const STEP_TONE = {
  pending: "neutral",
  running: "info",
  completed: "success",
  failed: "danger",
  skipped: "neutral",
} as const satisfies Record<string, Tone>;

/** The status of a step: any string the project sends, read as itself when it is not known. */
export function stepStatus(status: string): { label: string; tone: Tone } {
  const tone = own<Tone>(STEP_TONE, status);
  return tone
    ? { label: i18n.t(`runs:stepStatus.${status as keyof typeof STEP_TONE}`), tone }
    : { label: status, tone: "neutral" };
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
export const STEP_ROLE: Record<StepRole, string> = wordsOf(
  ["step", "sleep", "wait", "emit", "undo"],
  (role) => i18n.t(`runs:role.${role}`),
);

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
export const noSuchRun = () => i18n.t("runs:noSuchRun");

/** A run kept as it was when it could not be read again, on its page and in the side pane. */
export const staleRun = () => i18n.t("runs:staleRun");

/** A run whose journal has no row yet, in its timeline and in the side pane. */
export const noStepsYet = () => i18n.t("runs:noStepsYet");

/** The problem of an environment, when the platform answered 424 for it. */
export function problemOf(error: unknown): EnvironmentProblem | undefined {
  const failure = error as { status?: number; info?: { problem?: EnvironmentProblem } } | null;
  return failure?.status === FAILED_DEPENDENCY ? failure.info?.problem : undefined;
}

/** What a failed read of an environment shows: its problem, or the failure of the platform. */
export function failureOf(error: unknown) {
  const problem = problemOf(error);
  return problem ? PROBLEM[problem] : i18n.t("runs:environmentUnread");
}

/**
 * The HTTP status of a failed read. The generated hooks type their error as unknown here: the
 * `retry` of these queries takes any error, and the hooks infer their error type from it.
 */
export function statusOf(error: unknown) {
  return (error as { status?: number } | null)?.status;
}

/**
 * A 4xx: the platform refused the request itself (a run it does not have, a malformed id). Not the
 * one about what it asked and that failed: the same request may go through a moment later.
 */
export function isClientError(error: unknown) {
  const status = statusOf(error);
  return (
    typeof status === "number" && status >= 400 && status < 500 && status !== FAILED_DEPENDENCY
  );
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
 * The failure the engine gives a run whose execution was cut several times in a row (revision 19,
 * L8): what the application did each time, rather than what the engine recorded. Nothing for the
 * other failures.
 */
function cutWords(
  step: AdminRun["steps"][number] | undefined,
  error: { name?: string | null } | null,
) {
  if (error?.name !== "InterruptedError") return undefined;
  return step?.interruptions === undefined
    ? i18n.t("runs:diagnosis.cutOutsideSteps")
    : // Started again that many times, and cut each time, the first included.
      i18n.t("runs:diagnosis.cutInStep", { count: step.interruptions + 1 });
}

/**
 * Where a failed run failed and why: its last failed step, and that step's message or else the
 * run's. Either may be missing: a run can fail outside its steps, an error can have no message.
 */
export function failureIn(run: Pick<AdminRun, "steps" | "error">) {
  const step = run.steps.findLast((candidate) => candidate.status === "failed");
  const recorded = run.error as { name?: string; message?: string } | null;
  const message: string | undefined =
    cutWords(step, step?.error ?? recorded) ??
    step?.error?.message ??
    recorded?.message ??
    undefined;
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
  const { status, id } = behind ?? {};
  const who =
    status && id
      ? i18n.t("runs:diagnosis.turn.run", {
          id: shortId(id),
          status: runStatus(status).label.toLowerCase(),
        })
      : i18n.t("runs:diagnosis.turn.request");
  return {
    tone: status === "paused" || status === "blocked" ? "warning" : "neutral",
    text:
      value === ""
        ? i18n.t("runs:diagnosis.turn.oneByOne", { who })
        : // A long value is known by its hash, which says nothing to a reader.
          value.startsWith("sha256:")
          ? i18n.t("runs:diagnosis.turn.sameValue", { who })
          : i18n.t("runs:diagnosis.turn.value", { who, value }),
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
      text: i18n.t("runs:diagnosis.absent", { version: run.version, name: absentIn }),
    };
  }
  const open = [...run.steps]
    .reverse()
    .find((step) => !["completed", "skipped"].includes(step.status));
  const at = (iso: string) => absolute(iso, timeZone);
  // « (étape pay) », or nothing: where the run stands, in the sentences that say it aside.
  const where = open ? i18n.t("runs:diagnosis.inStep", { step: open.key }) : "";
  const late = (iso: string | null) => iso !== null && Date.parse(iso) < now - 5000;
  switch (run.status) {
    case "pending":
      if (run.turn) return turnWords(run.turn);
      return late(run.wakeAt)
        ? {
            tone: "warning",
            text: i18n.t("runs:diagnosis.due", { ago: ago(run.wakeAt, now) }),
          }
        : { tone: "neutral", text: i18n.t("runs:diagnosis.queued") };
    case "running": {
      const step = open
        ? i18n.t(open.attempts > 1 ? "runs:diagnosis.atStepAgain" : "runs:diagnosis.atStep", {
            step: open.key,
            attempt: open.attempts,
          })
        : "";
      const owner = run.leaseOwner
        ? i18n.t("runs:diagnosis.by", { worker: workerOf(run.leaseOwner) })
        : "";
      if (run.leaseUntil && Date.parse(run.leaseUntil) < now) {
        return {
          tone: "warning",
          text: i18n.t("runs:diagnosis.leaseOver", {
            owner,
            step,
            ago: ago(run.leaseUntil, now),
          }),
        };
      }
      return {
        tone: "info",
        text: run.leaseUntil
          ? i18n.t("runs:diagnosis.runningUntil", { owner, step, date: at(run.leaseUntil) })
          : i18n.t("runs:diagnosis.running", { owner, step }),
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
            text: i18n.t("runs:diagnosis.tryLate", {
              attempt: next,
              step: open.key,
              ago: ago(run.wakeAt!, now),
            }),
          };
        }
        const failure = open.error?.message
          ? i18n.t("runs:diagnosis.tryFailedWhy", {
              attempt: open.attempts,
              message: open.error.message,
            })
          : i18n.t("runs:diagnosis.tryFailed", { attempt: open.attempts });
        return {
          tone: "neutral",
          text: run.wakeAt
            ? i18n.t("runs:diagnosis.nextTryAt", {
                step: open.key,
                fromNow: fromNow(run.wakeAt, now),
                attempt: next,
                date: at(run.wakeAt),
                failure,
              })
            : i18n.t("runs:diagnosis.nextTry", { step: open.key, attempt: next, failure }),
        };
      }
      return late(run.wakeAt)
        ? {
            tone: "warning",
            text: i18n.t("runs:diagnosis.wakeLate", { ago: ago(run.wakeAt, now) }),
          }
        : {
            tone: "neutral",
            text: run.wakeAt
              ? i18n.t("runs:diagnosis.asleepUntil", {
                  where,
                  date: at(run.wakeAt),
                  fromNow: fromNow(run.wakeAt, now),
                })
              : i18n.t("runs:diagnosis.asleep", { where }),
          };
    case "waiting":
      return {
        tone: "warning",
        text: run.wakeAt
          ? i18n.t("runs:diagnosis.waitingUntil", {
              where,
              date: at(run.wakeAt),
              fromNow: fromNow(run.wakeAt, now),
            })
          : i18n.t("runs:diagnosis.waiting", { where }),
      };
    case "paused":
      return { tone: "warning", text: i18n.t("runs:diagnosis.paused") };
    case "blocked":
      return {
        tone: "danger",
        text: i18n.t("runs:diagnosis.blocked", { version: run.version }),
      };
    case "failed": {
      const { step: failed, message: said = i18n.t("errors:noMessage"), cause } = failureIn(run);
      // Drizzle names the statement, which says nothing of why: what Postgres said is enough (J37).
      const message = cause
        ? said.startsWith("Failed query:")
          ? cause
          : `${said} — ${cause}`
        : said;
      return {
        tone: "danger",
        text: failed
          ? i18n.t("runs:diagnosis.failedAt", {
              step: failed.key,
              count: failed.attempts,
              message,
            })
          : i18n.t("runs:diagnosis.failed", { message }),
      };
    }
    case "cancelled": {
      const why = (run.error as { message?: string } | null)?.message;
      return {
        tone: "neutral",
        text: why
          ? i18n.t("runs:diagnosis.cancelledWhy", { message: why })
          : i18n.t("runs:diagnosis.cancelled"),
      };
    }
    default:
      return null;
  }
}
