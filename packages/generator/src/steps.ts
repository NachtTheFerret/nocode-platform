import type { Step } from "@repo/definition";

/**
 * Every step of a list, however deep: in blocks, branches, `catch`, `finally` and `undo`. Steps
 * only: a value may be an object with an `op`.
 */
export function forEachStep(list: Step[], visit: (step: Step) => void) {
  for (const step of list) {
    visit(step);
    if ("steps" in step) {
      forEachStep(step.steps, visit);
    }
    if (step.op === "if") {
      forEachStep(step.then, visit);
      forEachStep(step.else ?? [], visit);
    }
    if (step.op === "try") {
      forEachStep(step.catch ?? [], visit);
      forEachStep(step.finally ?? [], visit);
    }
    if ("undo" in step && step.undo) {
      forEachStep(step.undo.steps, visit);
    }
  }
}

/** The events the steps of a list emit, and those they wait for, each once and in order. */
export function eventsOfSteps(list: Step[]) {
  const emits = new Set<string>();
  const waits = new Set<string>();
  forEachStep(list, (step) => {
    if (step.op === "emit") {
      emits.add(step.event);
    }
    if (step.op === "wait_for") {
      waits.add(step.event);
    }
  });
  const sorted = (names: Set<string>) =>
    [...names].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { emits: sorted(emits), waits: sorted(waits) };
}
