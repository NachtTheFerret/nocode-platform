import type { EnvironmentState } from "#src/api/generated/api.schemas";
import { PROBLEM, PROBLEM_SHORT, type Tone } from "#src/lib/runs";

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
  /** In a word or two: « Clé refusée ». */
  short: string;
  tone: Tone;
}

export function healthOf(check: Check): Health {
  // A failed check says so, whatever the previous one said.
  if (check.isError) {
    return { kind: "unverified", text: UNVERIFIED, short: "Non vérifié", tone: "danger" };
  }
  if (!check.data) {
    return { kind: "checking", text: "Vérification…", short: "Vérification…", tone: "neutral" };
  }
  if (check.data.state !== "up") {
    const state = check.data.state;
    return { kind: "problem", text: PROBLEM[state], short: PROBLEM_SHORT[state], tone: "danger" };
  }
  return { kind: "up", text: "Joignable", short: "Joignable", tone: "success" };
}

/**
 * An environment named like a production one is marked as such on every page of it (« prod »,
 * « Production 2 », « euProd »); not a « Préproduction », a « preprod » or a « non-prod », which
 * are named after it, nor a word that only holds « prod »: « Démo produit », « Reproduction »,
 * « product-api ».
 */
export function isProduction(name: string) {
  const plain = name.normalize("NFD").replace(/\p{M}/gu, "");
  return /(?<!(?:pre|non)[\s_-]?|\bre)prod(?!ui|uct(?!ion))/i.test(plain);
}
