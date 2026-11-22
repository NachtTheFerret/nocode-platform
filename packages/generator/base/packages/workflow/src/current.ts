import { AsyncLocalStorage } from "node:async_hooks";

import type { StepInfo, WorkflowContext, WorkflowDb } from "./context";

/**
 * What the runner, and a run in a request, give the primitives that need no `ctx`:
 * where a group starts among the undos, and a rollback to there.
 */
export interface EngineContext extends WorkflowContext {
  /** How many undos are pending: where a group starts. */
  undoMark(): number;
  /** Undoes the steps done since `index`, the latest first. */
  undoTo(index: number): Promise<void>;
}

/** Where the code of a workflow is: its context, and what numbers the keys that come back. */
export interface Place {
  ctx: EngineContext;
  /** How many times each key was met here: `log`, then `log#2`. */
  counts: Map<string, number>;
  /** Where the undos of the innermost group start: 0 outside of any. */
  undosFrom: number;
}

/** The step whose function runs: its information, and its transaction if it has one. */
export interface CurrentStep {
  info: StepInfo;
  tx?: WorkflowDb;
}

export const currentPlace = new AsyncLocalStorage<Place>();

export const currentStep = new AsyncLocalStorage<CurrentStep>();

/** Runs the code of a workflow, or of an undo, with its context known to the primitives. */
export function inPlace<T>(ctx: EngineContext, work: () => T): T {
  return currentPlace.run({ ctx, counts: new Map(), undosFrom: 0 }, work);
}
