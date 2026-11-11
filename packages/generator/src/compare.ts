import type { Event, Step, Workflow } from "@repo/definition";

import { containsExpr } from "./source";
import { transactionOutputs } from "./workflow";

/** Why a run under way could not go on with the new version. */
export interface BreakingChange {
  path: string;
  reason: string;
}

/** The two versions compared, and what breaks between them. */
interface Comparison {
  previous: Workflow;
  next: Workflow;
  changes: BreakingChange[];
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
  comparison: Comparison,
) {
  const { changes } = comparison;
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
    // What decides the branch or the turns of a loop is read again on replay: another one would
    // take a run that went through `then` into `else`, or give the outputs of a turn to another
    // item. Not an expression for another: it is journaled, and the replay reads it back.
    const decides = step.op === "if" ? "cond" : step.op === "loop" ? "items" : undefined;
    if (decides) {
      const before = setting(step, decides);
      const after = setting(candidate, decides);
      if (
        JSON.stringify(before) !== JSON.stringify(after) &&
        !(containsExpr(before) && containsExpr(after))
      ) {
        changes.push({ path: here, reason: `The step ${step.id} changed its ${decides}` });
      }
    }
    if (step.op === "transaction" && candidate.op === "transaction") {
      // Its journal holds only the values read outside it when the run went through it.
      const recorded = new Set(transactionOutputs(comparison.previous, step));
      const gained = transactionOutputs(comparison.next, candidate).filter(
        (id) => !recorded.has(id),
      );
      if (gained.length > 0) {
        changes.push({
          path: here,
          reason: `The transaction ${step.id} now gives ${gained.join(", ")}, which its runs under way did not record`,
        });
      }
    }
    for (const key of NESTED_LISTS) {
      const before = (setting(step, key) ?? []) as Step[];
      const after = (setting(candidate, key) ?? []) as Step[];
      // A step added in a block would run, on replay, before the steps that follow the block.
      compareSteps(before, after, `${here}.${key}`, false, comparison);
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
 * and so is changing the settings of a step: what it has already done stays in the journal. Not
 * a value a transaction now gives: its journal holds only what was read outside it, nor the
 * condition of an `if` or the items of a loop, read again unless an expression. A workflow run in
 * a request has no run under way, whatever it becomes.
 */
export function compareWorkflows(previous: Workflow, next: Workflow): BreakingChange[] {
  if (previous.trigger.type === "http") {
    return [];
  }
  const changes: BreakingChange[] = [];
  if (JSON.stringify(previous.trigger) !== JSON.stringify(next.trigger)) {
    changes.push({ path: "trigger", reason: "The trigger changed" });
  }
  compareSteps(previous.steps, next.steps, "steps", true, { previous, next, changes });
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
