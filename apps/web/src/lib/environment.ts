import type { EnvironmentState } from "#src/api/generated/api.schemas";
import { PROBLEM, type Tone } from "#src/lib/runs";

// How an environment is doing, derived once from its last check: the sidebar, the home page, the
// project page and the overview all say it the same way.

/** What the check of an environment gives: its data and whether the last read failed. */
interface Check {
  data?: EnvironmentState | undefined;
  isError: boolean;
}

export const UNVERIFIED = "L'outil n'a pas pu vérifier cet environnement";

/**
 * The environment, when its last check found it up. A failed check keeps the data of the one
 * before, which no longer holds: its runs and failures are no longer known.
 */
export function upOf(check: Check) {
  return !check.isError && check.data?.state === "up" ? check.data : undefined;
}

export interface Health {
  kind: "checking" | "unverified" | "problem" | "up";
  /** In a few words: « Joignable », « Clé refusée : … ». */
  text: string;
  tone: Tone;
}

export function healthOf(check: Check): Health {
  // A failed check says so, whatever the previous one said.
  if (check.isError) {
    return { kind: "unverified", text: UNVERIFIED, tone: "danger" };
  }
  if (!check.data) {
    return { kind: "checking", text: "Vérification…", tone: "neutral" };
  }
  if (check.data.state !== "up") {
    return { kind: "problem", text: PROBLEM[check.data.state], tone: "danger" };
  }
  return { kind: "up", text: "Joignable", tone: "success" };
}
