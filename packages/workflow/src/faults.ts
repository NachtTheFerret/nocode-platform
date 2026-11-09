/**
 * Where the runner and the dispatcher can be interrupted by the tests. An engine without `faults`
 * goes through none of this.
 */
export type FaultPoint =
  /** The run has just been claimed; nothing of it was replayed yet. */
  | "after-claim"
  /** A step's function returned; its checkpoint is not written. Inside the transaction of a transactional step. */
  | "before-checkpoint"
  /** The checkpoint is written, its transaction is not committed. */
  | "before-commit"
  /** The checkpoint is committed. */
  | "after-checkpoint"
  /** In `waitFor`: the wait is committed, nothing has looked for an emission yet. */
  | "wait-registered"
  /** A sleep or a wait is about to suspend the run; for a wait, inside the transaction that holds the run row. */
  | "before-suspend"
  /** The dispatcher has done all of its writes, and has not committed them. */
  | "dispatcher-before-commit"
  /** The dispatcher has committed; the wake-ups are not sent. */
  | "dispatcher-after-commit"
  /** A new run is committed; its wake-up is not sent. */
  | "before-enqueue";

export interface FaultContext {
  point: FaultPoint;
  runId?: string;
  stepKey?: string;
}

export interface Faults {
  at(fault: FaultContext): void | Promise<void>;
}

/**
 * Thrown by a fault: the worker is gone at that point. The execution stops there, with nothing
 * cleaned up: no failure recorded, no lease released, as a process that dies leaves things.
 */
export class SimulatedCrash extends Error {
  constructor(point: FaultPoint) {
    super(`Simulated crash at ${point}`);
    this.name = "SimulatedCrash";
  }
}

export interface FaultRule {
  point: FaultPoint;
  stepKey?: string;
  runId?: string;
  /** What happens at that point: a simulated crash, unless told otherwise. */
  action?: (fault: FaultContext) => void | Promise<void>;
}

/** The faults of a test: each rule fires once, at the first point it matches. */
export class FaultPlan implements Faults {
  private readonly rules: FaultRule[];
  /** The faults that fired, in order. */
  readonly fired: FaultContext[] = [];

  constructor(...rules: FaultRule[]) {
    this.rules = rules;
  }

  arm(rule: FaultRule) {
    this.rules.push(rule);
  }

  async at(fault: FaultContext) {
    const rule = this.rules.find(
      (candidate) =>
        candidate.point === fault.point &&
        (candidate.stepKey === undefined || candidate.stepKey === fault.stepKey) &&
        (candidate.runId === undefined || candidate.runId === fault.runId),
    );
    if (!rule) {
      return;
    }
    this.rules.splice(this.rules.indexOf(rule), 1);
    this.fired.push(fault);
    if (!rule.action) {
      throw new SimulatedCrash(fault.point);
    }
    await rule.action(fault);
  }
}
