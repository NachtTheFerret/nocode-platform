import { servesAdmin } from "@repo/schemas";

import type { Project, ProjectEnvironmentsItem } from "#src/api/generated/api.schemas";
// The test mode of the editor (ADR 0020, revised on 2026-12-09): the routes `/admin/v1/test` of
// the APIs of the environment chosen, Local or Dev, called through the generated client. The API
// of the tool relays them for Dev; this browser answers them for Local (`lib/local/relay.ts`), with
// the key it keeps.
import { i18n } from "#src/i18n/i18n";
import { defaultEnvironmentOf } from "#src/lib/environment";
import { type EnvironmentPlace, placeOf } from "#src/lib/links";
import { getPreferences, type Preferences, setPreferences } from "#src/lib/preferences";
import { PROBLEM, problemOf, statusOf } from "#src/lib/runs";

/** An API of the environment tested: where it answers, and how the console names it. */
export interface TestedApi {
  applicationId: string;
  slug: string;
  name: string;
  url: string;
}

/** The environment of the test mode: Local, read by this browser, or Dev, through the tool. */
export interface TestedEnvironment extends EnvironmentPlace {
  name: string;
  /** Local: this browser calls it, with its key. */
  local: boolean;
  /** The branch it runs; null until set. */
  branch: string | null;
  /** The other environments of the project, which its emissions never reach. */
  others: string[];
}

/**
 * Whether the test mode runs on an environment: Local, and Dev unless it is marked protected (the
 * platform refuses it there, as it refuses the writes of its rows).
 */
export function testable(
  environment: Pick<ProjectEnvironmentsItem, "readByBrowser" | "deployedByTool" | "protected">,
) {
  return environment.readByBrowser || (environment.deployedByTool && !environment.protected);
}

/** Whether an environment is one of those with a test mode, Local or Dev, protected or not. */
export function hasTestMode(
  environment: Pick<ProjectEnvironmentsItem, "readByBrowser" | "deployedByTool">,
) {
  return environment.readByBrowser || environment.deployedByTool;
}

/**
 * An environment visited, remembered: the sidebar of a page without one shows it, and the test
 * mode keeps the last one with a test mode. A visit to Production turned the test mode to it,
 * which has none (first pass of the staging test of 2026-12-13).
 */
export function rememberPlace(
  project: string,
  environment: Pick<ProjectEnvironmentsItem, "slug" | "readByBrowser" | "deployedByTool">,
) {
  const place = { project, environment: environment.slug };
  const same = (kept: Preferences["lastPlace"]) =>
    kept?.project === place.project && kept.environment === place.environment;
  const { lastPlace, lastTested } = getPreferences();
  const change = {
    ...(!same(lastPlace) && { lastPlace: place }),
    ...(hasTestMode(environment) && !same(lastTested) && { lastTested: place }),
  };
  if (Object.keys(change).length > 0) setPreferences(change);
}

/**
 * The environment the test mode drives while the console shows `shown`: that one when it has a
 * test mode (a protected Dev says why it has none); else the one with a test mode visited last,
 * else the project's Dev, else its first with one.
 */
export function testedEnvironmentOf(
  project: Project,
  shown: ProjectEnvironmentsItem | undefined,
  lastTested: Preferences["lastTested"],
) {
  if (!shown || hasTestMode(shown)) return shown;
  const last =
    lastTested?.project === project.slug
      ? project.environments.find((candidate) => candidate.slug === lastTested.environment)
      : undefined;
  const candidates = [last, defaultEnvironmentOf(project), ...project.environments];
  return candidates.find((candidate) => candidate && hasTestMode(candidate)) ?? shown;
}

/** Why an environment has no test mode: neither Local nor Dev, or a Dev marked protected. */
export function untestable(
  environment: Pick<ProjectEnvironmentsItem, "name"> &
    Partial<Pick<ProjectEnvironmentsItem, "deployedByTool" | "protected">>,
) {
  if (environment.deployedByTool && environment.protected) {
    return i18n.t("testMode:why.protected", { name: environment.name });
  }
  return i18n.t("testMode:why.deployed", { name: environment.name });
}

export function testedOf(
  project: Project,
  environment: ProjectEnvironmentsItem,
): TestedEnvironment {
  return {
    ...placeOf(project, environment),
    name: environment.name,
    local: environment.readByBrowser,
    branch: environment.branch,
    others: project.environments
      .filter((other) => other.id !== environment.id)
      .map((other) => other.name),
  };
}

/** The APIs an environment deploys, which the test mode drives. */
export function testedApis(project: Project, environment: ProjectEnvironmentsItem): TestedApi[] {
  return environment.deployments.flatMap((deployment) => {
    const application = project.applications.find((item) => item.id === deployment.applicationId);
    return application && servesAdmin(application)
      ? [
          {
            applicationId: application.id,
            slug: application.slug,
            name: application.name,
            url: deployment.url,
          },
        ]
      : [];
  });
}

/** What the project said of a refusal, as the tool or the browser's relay gave it. */
function messageOf(error: unknown) {
  const message = (error as { info?: { message?: unknown } } | null)?.info?.message;
  return Array.isArray(message) ? message.join(" ; ") : typeof message === "string" ? message : "";
}

/** The 409 of an environment whose test mode is not open: Dev not deployed again since. */
export function testModeClosed(error: unknown) {
  return statusOf(error) === 409 && messageOf(error).startsWith("The test mode is not open");
}

/**
 * Why the test mode is not open in an environment, and what opens it. Dev opens it once deployed
 * again (ADMIN_TEST_MODE=on), if the code of the project reads that setting: one generated before
 * it does not, and the console cannot tell the two apart.
 */
export function closedText(environment: Pick<TestedEnvironment, "name" | "local">) {
  return environment.local
    ? i18n.t("testMode:why.closedLocal")
    : i18n.t("testMode:why.closed", { name: environment.name });
}

/**
 * What a failure of the test mode says: what the project or the tool said of it, or
 * `fallback` for another one.
 */
export function testFailure(
  error: unknown,
  api: TestedApi | undefined,
  environment: Pick<TestedEnvironment, "name" | "local">,
  fallback: string,
) {
  const status = statusOf(error);
  const said = messageOf(error);
  const name = api?.name ?? environment.name;
  if (status === 400) {
    return said === ""
      ? i18n.t("testMode:why.badValues", { name })
      : i18n.t("testMode:why.badValuesSaying", { name, reason: said });
  }
  if (status === 403) {
    // A Dev protected since the console last read it: the tool refuses it, as it is now.
    const isProtected = said.startsWith("This environment is protected");
    return untestable({ ...environment, deployedByTool: isProtected, protected: isProtected });
  }
  if (testModeClosed(error)) {
    return closedText(environment);
  }
  if (status === 404 && said.startsWith("No API of this id")) {
    return i18n.t("testMode:why.notDeployed", { name, environment: environment.name });
  }
  if (status === 404 && said.startsWith("No test mode")) {
    return i18n.t("testMode:why.notOpen", { name, reason: said });
  }
  const cut = status === 409 ? /^The workflow (.+) is disabled$/.exec(said)?.[1] : undefined;
  if (cut !== undefined) {
    return i18n.t("testMode:disabled.refused", {
      workflow: cut,
      environment: environment.name,
    });
  }
  if (status === 404 || status === 409) {
    return said === ""
      ? i18n.t("testMode:why.status", { name, status })
      : i18n.t("testMode:why.statusSaying", { name, status, reason: said });
  }
  const problem = problemOf(error);
  if (problem === "unreachable") {
    return environment.local && api
      ? i18n.t("testMode:why.unreachableLocal", { name: api.name, url: api.url })
      : i18n.t("testMode:why.unreachable", { name, environment: environment.name });
  }
  if (problem === "refused" && environment.local) {
    return i18n.t("testMode:why.refused", { name });
  }
  if (problem === "failed" && said.includes("a redirect")) {
    return environment.local && api
      ? i18n.t("testMode:why.redirectLocal", { name: api.name, url: api.url })
      : i18n.t("testMode:why.redirect", { name });
  }
  if (problem === "outdated") {
    return i18n.t("testMode:why.outdated", { name });
  }
  return problem ? `${PROBLEM[problem]}.` : fallback;
}

const SENT_PREFIX = "nocode.local-sent";
/** The emissions this browser sent, remembered: at most so many, the latest. */
const MAX_SENT = 200;

/** The emissions sent from this browser, which the list says « envoyé par vous ». */
export function sentIds(environmentId: string): Set<string> {
  try {
    return new Set(
      JSON.parse(
        window.localStorage.getItem(`${SENT_PREFIX}.${environmentId}`) ?? "[]",
      ) as string[],
    );
  } catch {
    return new Set();
  }
}

export function rememberSent(environmentId: string, id: string) {
  const ids = [...sentIds(environmentId), id].slice(-MAX_SENT);
  try {
    window.localStorage.setItem(`${SENT_PREFIX}.${environmentId}`, JSON.stringify(ids));
  } catch {
    // This browser keeps nothing: the emission says « reçu ».
  }
}
