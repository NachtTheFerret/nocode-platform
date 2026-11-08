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
  /** In `waitFor`, between looking for an emission already there and registering the wait. */
  | "wait-registering"
  /** A sleep or a wait is about to suspend the run. */
  | "before-suspend"
  /** The dispatcher has done all of its writes, and has not committed them. */
  | "dispatcher-before-commit"
  /** The dispatcher has committed; the wake-ups are not sent. */
  | "dispatcher-after-commit"
  /** A new run is committed; its wake-up is not sent. */
  | "before-enqueue";

export interface FaultContext {
  point: FaultPoint;
  workerId: string;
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
  /** How many times the rule applies. Once by default. */
  times?: number;
}

/** The faults of a test: each rule fires at the first points it matches, then is spent. */
export class FaultPlan implements Faults {
  private readonly rules: { rule: FaultRule; left: number }[] = [];
  /** The faults that fired, in order. */
  readonly fired: FaultContext[] = [];

  constructor(...rules: FaultRule[]) {
    for (const rule of rules) {
      this.arm(rule);
    }
  }

  arm(rule: FaultRule) {
    this.rules.push({ rule, left: rule.times ?? 1 });
  }

  async at(fault: FaultContext) {
    const armed = this.rules.find(
      ({ rule, left }) =>
        left > 0 &&
        rule.point === fault.point &&
        (rule.stepKey === undefined || rule.stepKey === fault.stepKey) &&
        (rule.runId === undefined || rule.runId === fault.runId),
    );
    if (!armed) {
      return;
    }
    armed.left -= 1;
    this.fired.push(fault);
    if (!armed.rule.action) {
      throw new SimulatedCrash(fault.point);
    }
    await armed.rule.action(fault);
  }
}
