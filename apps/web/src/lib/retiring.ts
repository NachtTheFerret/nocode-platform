import type { AdminWorkflows, EnvironmentHealth } from "#src/api/generated/api.schemas";
import { i18n } from "#src/i18n/i18n";
import { upOf } from "#src/lib/environment";

/** The admin API revision whose workflows say their unfinished runs by version (ADR 0022). */
export const UNFINISHED_REVISION = 14;

/** An environment as the editor read it: its check, then its workflows once it is up. */
export interface EnvironmentReading {
  name: string;
  health: { data?: EnvironmentHealth | undefined; isError: boolean };
  workflows: { data?: AdminWorkflows | undefined; isError: boolean };
}

/** An environment whose unfinished runs still use a version, and how many. */
export interface RunsLeft {
  name: string;
  unfinished: number;
}

/** The environments whose unfinished runs use version `version` of the workflow `slug`. */
export function runsLeftOf(
  slug: string,
  version: number,
  environments: readonly EnvironmentReading[],
): RunsLeft[] {
  return environments.flatMap(({ name, workflows }) => {
    const unfinished = unfinishedOf(workflows.data, slug, version);
    return unfinished > 0 ? [{ name, unfinished }] : [];
  });
}

const unfinishedOf = (read: AdminWorkflows | undefined, slug: string, version: number) =>
  read?.workflows
    .find((workflow) => workflow.slug === slug)
    ?.versions.find((candidate) => candidate.version === version)?.unfinished ?? 0;

/** Whether a version kept beside its workflow can be retired, and why not. */
export type Retiring =
  /** No unfinished run uses it, in every environment the tool reads. */
  | { kind: "retirable" }
  /** Runs still use it somewhere: nothing to say, it drains. */
  | { kind: "draining" }
  /** Still reading. */
  | { kind: "reading" }
  /** Environments that do not say: the proposal waits for them (ADR 0022). */
  | { kind: "waiting"; environments: { name: string; why: string }[] };

/**
 * Whether version `version` of the workflow `slug` can be retired: no unfinished run on it in any
 * environment the tool reads. An environment with no API is not read and does not count; one that
 * does not answer, or too old to count runs by version, suspends the proposal.
 */
export function retiringOf(
  slug: string,
  version: number,
  environments: readonly EnvironmentReading[],
): Retiring {
  const waiting: { name: string; why: string }[] = [];
  let reading = false;
  let draining = false;
  for (const environment of environments) {
    const { health, workflows } = environment;
    if (health.isError) {
      waiting.push({ name: environment.name, why: i18n.t("runs:retiring.down") });
      continue;
    }
    if (!health.data) {
      reading = true;
      continue;
    }
    const state = health.data.environment.state;
    if (state === "none") continue;
    const up = upOf(health);
    if (!up) {
      waiting.push({ name: environment.name, why: i18n.t("runs:retiring.down") });
      continue;
    }
    if (up.revision < UNFINISHED_REVISION) {
      waiting.push({
        name: environment.name,
        why: i18n.t("runs:retiring.outdated"),
      });
      continue;
    }
    if (workflows.isError) {
      waiting.push({ name: environment.name, why: i18n.t("runs:retiring.down") });
      continue;
    }
    if (!workflows.data) {
      reading = true;
      continue;
    }
    if (unfinishedOf(workflows.data, slug, version) > 0) draining = true;
  }
  // Runs on it somewhere: it drains whatever the others say.
  if (draining) return { kind: "draining" };
  if (waiting.length > 0) return { kind: "waiting", environments: waiting };
  if (reading) return { kind: "reading" };
  return { kind: "retirable" };
}
