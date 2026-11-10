import type { EnvironmentProblem, RunStatus } from "@repo/schemas";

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

export const PROBLEM: Record<EnvironmentProblem, string> = {
  unreachable: "Injoignable : pas de réponse",
  refused: "Clé refusée : vérifiez la clé ADMIN_API_KEY",
  closed: "API d'administration fermée : pas de clé ADMIN_API_KEY dans son .env",
  incompatible: "Réponse illisible : le projet suit une autre version de l'API d'administration",
  failed: "L'API du projet a échoué",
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

/**
 * An environment that refuses the key will not take it on a retry: what the platform says of it
 * shows at once. Its own failures are retried, as by default.
 */
export function retryUnlessEnvironment(failureCount: number, error: unknown) {
  return problemOf(error) === undefined && failureCount < 3;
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
