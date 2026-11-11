import type { AdminRun, EnvironmentProblem, RunStatus, StepRole } from "@repo/schemas";

// The words of the runs, in French, in one place: the statuses, the problems of an environment,
// the dates and the durations.

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

export const RUN_STATUS: Record<RunStatus, { label: string; tone: Tone }> = {
  pending: { label: "En file", tone: "neutral" },
  running: { label: "En cours", tone: "info" },
  sleeping: { label: "En sommeil", tone: "neutral" },
  waiting: { label: "Attend un événement", tone: "warning" },
  paused: { label: "En pause", tone: "warning" },
  completed: { label: "Terminé", tone: "success" },
  failed: { label: "Échoué", tone: "danger" },
  cancelled: { label: "Annulé", tone: "neutral" },
};

/** A status the engine adds one day reads as itself, rather than breaking the page. */
export function runStatus(status: string) {
  return RUN_STATUS[status as RunStatus] ?? { label: status, tone: "neutral" as const };
}

export const STEP_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "En attente", tone: "neutral" },
  running: { label: "En cours", tone: "info" },
  completed: { label: "Fait", tone: "success" },
  failed: { label: "Échoué", tone: "danger" },
  skipped: { label: "Ignoré", tone: "neutral" },
};

export const STEP_KIND: Record<string, string> = {
  step: "Étape",
  sleep: "Pause",
  wait: "Attente d'un événement",
};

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

export const PROBLEM: Record<EnvironmentProblem, string> = {
  unreachable: "Injoignable : pas de réponse",
  refused: "Clé refusée : vérifiez la clé ADMIN_API_KEY",
  closed: "API d'administration fermée : pas de clé ADMIN_API_KEY dans son .env",
  incompatible: "Réponse illisible : le projet suit une autre version de l'API d'administration",
  failed: "L'API du projet a échoué",
  outdated: "Version ancienne de l'API d'administration : régénérez le projet",
};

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

/** A 4xx: the platform refused the request itself (a run it does not have, a malformed id). */
export function isClientError(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500;
}

/**
 * What a retry would only get again shows at once: a request the platform refused (4xx), or an
 * environment that refuses the key. No answer, and a failure of the platform, are retried.
 */
export function retryUnlessEnvironment(failureCount: number, error: unknown) {
  return problemOf(error) === undefined && !isClientError(error) && failureCount < 3;
}

const relative = new Intl.RelativeTimeFormat("fr", { numeric: "auto" });
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["second", 60],
  ["minute", 60],
  ["hour", 24],
  ["day", 30],
  ["month", 12],
  ["year", Number.POSITIVE_INFINITY],
];

/** « il y a 3 min » */
export function ago(iso: string | null, now = Date.now()) {
  if (iso === null) {
    return "—";
  }
  let amount = (Date.parse(iso) - now) / 1000;
  for (const [unit, size] of STEPS) {
    // Rounded first: 59.6 seconds is a minute, not « 60 secondes ».
    const rounded = Math.round(amount);
    if (Math.abs(rounded) < size) {
      return relative.format(rounded, unit);
    }
    amount /= size;
  }
  return iso;
}

const decimal = new Intl.NumberFormat("fr", { maximumFractionDigits: 1 });
const kilobytes = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

/** « 812 o », « 4,2 ko » : never « 0 ko » for a value that has bytes. */
export function sizeOf(bytes: number) {
  return bytes < 1000 ? `${bytes} o` : `${kilobytes.format(bytes / 1000)} ko`;
}

/** The milliseconds between two dates, until now for what is not finished. */
export function milliseconds(from: string | null, to: string | null, now = Date.now()) {
  return from === null
    ? null
    : Math.max(0, (to === null ? now : Date.parse(to)) - Date.parse(from));
}

/** « 40 ms », « 1,2 s », « 3 min », « 1 h 5 min »: until now for what is not finished. */
export function duration(from: string | null, to: string | null, now = Date.now()) {
  if (from === null) {
    return "—";
  }
  const ms = (to === null ? now : Date.parse(to)) - Date.parse(from);
  if (ms < 1000) {
    return `${Math.max(0, Math.round(ms))} ms`;
  }
  // To the tenth, as it shows: 59.96 seconds is a minute, not « 60 s ».
  const seconds = Math.round(ms / 100) / 10;
  if (seconds < 60) {
    return `${decimal.format(seconds)} s`;
  }
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

const clocks = {
  local: new Intl.DateTimeFormat("fr", { dateStyle: "short", timeStyle: "medium" }),
  utc: new Intl.DateTimeFormat("fr", { dateStyle: "short", timeStyle: "medium", timeZone: "UTC" }),
};

/** The worker of a lease, which the engine writes `<worker>:<claim>`. */
export function workerOf(leaseOwner: string) {
  return leaseOwner.replace(/:[^:]*$/, "");
}

/**
 * Why a run that is not finished is where it is, from what the admin API returns: the first thing
 * an operator looks for. `now` is the clock of Postgres when it can be had, which every delay
 * follows. Null for a run that completed.
 */
export function diagnosis(
  run: AdminRun,
  now = Date.now(),
  timeZone: "local" | "utc" = "local",
): { tone: Tone; text: string } | null {
  const open = [...run.steps]
    .reverse()
    .find((step) => !["completed", "skipped"].includes(step.status));
  const at = (iso: string) =>
    clocks[timeZone].format(new Date(iso)) + (timeZone === "utc" ? " UTC" : "");
  const late = (iso: string | null) => iso !== null && Date.parse(iso) < now - 5000;
  switch (run.status) {
    case "pending":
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
      return late(run.wakeAt)
        ? {
            tone: "warning",
            text: `Aurait dû se réveiller ${ago(run.wakeAt, now)} : réveil en retard.`,
          }
        : {
            tone: "neutral",
            text: `Dort${open ? ` (étape ${open.key})` : ""} jusqu'au ${run.wakeAt ? `${at(run.wakeAt)}, ${ago(run.wakeAt, now)}` : "—"}.`,
          };
    case "waiting":
      return {
        tone: "warning",
        text: `Attend un événement${open ? ` (étape ${open.key})` : ""}${run.wakeAt ? ` ; abandonne le ${at(run.wakeAt)}, ${ago(run.wakeAt, now)}, et continue alors avec null` : ""}.`,
      };
    case "paused":
      return { tone: "warning", text: "En pause : il reprend quand on le relance." };
    case "failed": {
      const failed = run.steps.findLast((step) => step.status === "failed");
      const message =
        failed?.error?.message ??
        (run.error as { message?: string } | null)?.message ??
        "sans message";
      return {
        tone: "danger",
        text: failed
          ? `Échoué à l'étape ${failed.key} après ${failed.attempts} essai${failed.attempts > 1 ? "s" : ""} : ${message}`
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
