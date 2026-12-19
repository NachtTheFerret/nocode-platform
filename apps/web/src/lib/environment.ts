import { type EnvironmentProblem, type EnvironmentState, servesAdmin } from "@repo/schemas";

import type { EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { i18n } from "#src/i18n/i18n";
import { PROBLEM, PROBLEM_SHORT, type Tone } from "#src/lib/runs";

// How an environment is doing, derived once from its last check: the sidebar, the home page, the
// project page and the overview all say it the same way.

/** What the check of an environment gives: its data and whether the last read failed. */
interface Check {
  data?: EnvironmentState | undefined;
  isError: boolean;
}

export const unverified = () => i18n.t("environments:health.unverified");

/**
 * Whether the platform reads the environment (Local is read by the browser) and keeps no key for
 * one of its APIs: nothing reads there until it has one. Dev's is the tool's to make, at a deploy;
 * another's is given in its settings.
 */
export function lacksKey(
  project: Pick<Project, "applications">,
  environment: Pick<Project["environments"][number], "readByBrowser" | "deployments">,
) {
  return (
    !environment.readByBrowser &&
    environment.deployments.some(
      (deployment) =>
        deployment.keySetAt === null &&
        project.applications.some(
          (application) => application.id === deployment.applicationId && servesAdmin(application),
        ),
    )
  );
}

/**
 * The problem of an API of an environment, in words. In Dev the key is the tool's: refused, the
 * application still runs with the one before, until its deploy starts it again; nobody has
 * another to give.
 */
export function problemSaid(
  problem: EnvironmentProblem,
  environment: Pick<Project["environments"][number], "name" | "deployedByTool"> | undefined,
) {
  return problem === "refused" && environment?.deployedByTool
    ? i18n.t("environments:health.keyOnItsWay", { name: environment.name })
    : PROBLEM[problem];
}

/** Over the data of a page whose check of its environment could not be read again. */
export const staleHealth = () => i18n.t("environments:health.stale");

/**
 * The environment as the last check that answered found it, when up: what a page draws. A check
 * that fails after it keeps it on the page, said stale (`StaleNotice`).
 */
export function lastUpOf(health: EnvironmentHealth | undefined) {
  return health?.environment.state === "up" ? health.environment : undefined;
}

/**
 * The environment, when its last check found it up: what may be read of it now (its workflows,
 * its runs). A failed check keeps the data of the one before, which no longer holds.
 */
export function upOf(check: { data?: EnvironmentHealth | undefined; isError: boolean }) {
  return check.isError ? undefined : lastUpOf(check.data);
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
    return {
      kind: "unverified",
      text: unverified(),
      short: i18n.t("environments:overall.notChecked"),
      tone: "danger",
    };
  }
  if (!check.data) {
    return {
      kind: "checking",
      text: i18n.t("environments:overall.checkingNow"),
      short: i18n.t("environments:overall.checkingNow"),
      tone: "neutral",
    };
  }
  if (check.data.state !== "up") {
    const state = check.data.state;
    return { kind: "problem", text: PROBLEM[state], short: PROBLEM_SHORT[state], tone: "danger" };
  }
  return {
    kind: "up",
    text: i18n.t("environments:health.up"),
    short: i18n.t("environments:health.up"),
    tone: "success",
  };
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

/**
 * The environment a project opens on when none was chosen: Dev, the one the tool deploys (ADR
 * 0020), else one named so, else the first.
 */
export function defaultEnvironmentOf(project: Pick<Project, "environments">) {
  return (
    project.environments.find((candidate) => candidate.deployedByTool) ??
    project.environments.find((candidate) => candidate.slug === "dev") ??
    project.environments[0]
  );
}

/**
 * Why an API that answers has no runs of its own, on its card and its page: the runs of the
 * environment do not read now, it claims workflows the database does not know, or it does not
 * describe its workflows. Only the last asks to regenerate, and only before revision 2: a project
 * just made answers before its runs read, and was asked to regenerate (first pass of the staging
 * test of 2026-12-13).
 */
export function uncountedOf(
  state: EnvironmentHealth["applications"][number],
  health: EnvironmentHealth,
) {
  if (health.environment.state !== "up") {
    return i18n.t("environments:uncounted.notNow");
  }
  if (
    health.notices.some(
      (notice) => notice.kind === "notInDatabase" && notice.applicationId === state.applicationId,
    )
  ) {
    return i18n.t("environments:uncounted.notInDatabase");
  }
  if ((state.revision ?? 0) < 2) {
    return i18n.t("environments:uncounted.outdated");
  }
  return i18n.t("environments:uncounted.unread");
}
