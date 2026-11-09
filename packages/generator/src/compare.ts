import type { Event, Step, Workflow } from "@repo/definition";

/** Why a run under way could not go on with the new version. */
export interface BreakingChange {
  path: string;
  reason: string;
}

const NESTED_LISTS = ["steps", "then", "else", "catch", "finally"] as const;

/** The settings a run's journal depends on: a value memoized from another table is another shape. */
const IDENTITY_KEYS = ["table", "block", "event"] as const;

const setting = (step: Step, key: string) => (step as unknown as Record<string, unknown>)[key];

function compareSteps(
  previous: Step[],
  next: Step[],
  path: string,
  mayGrow: boolean,
  changes: BreakingChange[],
) {
  previous.forEach((step, index) => {
    const here = `${path}.${index}`;
    const candidate = next[index];
    if (!candidate) {
      changes.push({ path: here, reason: `The step ${step.id} was removed` });
      return;
    }
    if (candidate.id !== step.id) {
      const moved = next.some((other) => other.id === step.id);
      changes.push({
        path: here,
        reason: `The step ${step.id} was ${moved ? "moved" : "replaced by " + candidate.id}`,
      });
      return;
    }
    if (candidate.op !== step.op) {
      changes.push({ path: here, reason: `The step ${step.id} changed its operation` });
      return;
    }
    for (const key of IDENTITY_KEYS) {
      if (setting(step, key) !== setting(candidate, key)) {
        changes.push({ path: here, reason: `The step ${step.id} changed its ${key}` });
      }
    }
    for (const key of NESTED_LISTS) {
      const before = (setting(step, key) ?? []) as Step[];
      const after = (setting(candidate, key) ?? []) as Step[];
      // A step added in a block would run, on replay, before the steps that follow the block.
      compareSteps(before, after, `${here}.${key}`, false, changes);
    }
  });
  if (!mayGrow) {
    for (const [index, step] of next.entries()) {
      if (index >= previous.length) {
        changes.push({
          path: `${path}.${index}`,
          reason: `The step ${step.id} was added in a block`,
        });
      }
    }
  }
}

/**
 * What stops a run under way from replaying on the new version. Adding steps at the end is fine,
 * and so is changing the settings of a step: what it has already done stays in the journal. A
 * workflow run in a request has no run under way.
 */
export function compareWorkflows(previous: Workflow, next: Workflow): BreakingChange[] {
  if (next.trigger.type === "http" && previous.trigger.type === "http") {
    return [];
  }
  const changes: BreakingChange[] = [];
  if (JSON.stringify(previous.trigger) !== JSON.stringify(next.trigger)) {
    changes.push({ path: "trigger", reason: "The trigger changed" });
  }
  compareSteps(previous.steps, next.steps, "steps", true, changes);
  return changes;
}

/** A payload only gains optional fields: the runs and the emissions under way hold the old one. */
export function compareEvents(previous: Event, next: Event): BreakingChange[] {
  const changes: BreakingChange[] = [];
  const isOptional = (field: { optional?: boolean | undefined; default?: unknown }) =>
    field.optional === true || field.default !== undefined;
  for (const [name, field] of Object.entries(previous.payload)) {
    const after = next.payload[name];
    if (!after) {
      changes.push({ path: `payload.${name}`, reason: `The field ${name} was removed` });
    } else if (JSON.stringify(after) !== JSON.stringify(field)) {
      changes.push({ path: `payload.${name}`, reason: `The field ${name} changed` });
    }
  }
  for (const [name, field] of Object.entries(next.payload)) {
    if (!(name in previous.payload) && !isOptional(field)) {
      changes.push({ path: `payload.${name}`, reason: `The new field ${name} is not optional` });
    }
  }
  return changes;
}
