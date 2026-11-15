// The tools of the test mode, in development only: the breakpoints, a run let go on once past
// one, and a run that goes step by step. In the memory of the app: the console of the platform
// sends the breakpoints again when the app restarts. A run stopped at one is `paused` in
// Postgres, and survives a restart.

/** A breakpoint: before the step `step` (its full key, `shipping.label`) of the workflow. */
export interface Breakpoint {
  workflow: string;
  step: string;
}

/** At most this many breakpoints in an app: a list a person sets, not a program. */
export const MAX_BREAKPOINTS = 500;

const pointOf = (workflow: string, step: string) => `${workflow} ${step}`;

export class TestTools {
  private breakpoints = new Map<string, Breakpoint>();
  /** The step each run was let go on past, once: `<run> <key>`. */
  private readonly passes = new Set<string>();
  /** The runs that stop before their next step, whatever it is. */
  private readonly stepping = new Set<string>();

  /** Replaces the breakpoints of the app. */
  setBreakpoints(breakpoints: readonly Breakpoint[]) {
    if (breakpoints.length > MAX_BREAKPOINTS) {
      throw new RangeError(`At most ${MAX_BREAKPOINTS} breakpoints`);
    }
    this.breakpoints = new Map(
      breakpoints.map((point) => [pointOf(point.workflow, point.step), { ...point }]),
    );
  }

  /** The breakpoints, in the order they were given. */
  listBreakpoints(): Breakpoint[] {
    return [...this.breakpoints.values()].map((point) => ({ ...point }));
  }

  /**
   * Whether the run stops before the step `key` of its workflow: a breakpoint on it, or a run that
   * goes step by step. The step it was let go on past, it passes once.
   */
  stopsAt(runId: string, workflow: string, key: string): boolean {
    if (this.passes.delete(`${runId} ${key}`)) {
      return false;
    }
    if (this.stepping.delete(runId)) {
      return true;
    }
    return this.breakpoints.has(pointOf(workflow, key));
  }

  /**
   * Lets the run go on past the step `key` it stopped at; `step`: until its next step only.
   * Undone by `forget` if the run could not be let go on.
   */
  letGo(runId: string, key: string, { step = false }: { step?: boolean } = {}) {
    this.passes.add(`${runId} ${key}`);
    if (step) {
      this.stepping.add(runId);
    } else {
      this.stepping.delete(runId);
    }
  }

  forget(runId: string, key: string) {
    this.passes.delete(`${runId} ${key}`);
    this.stepping.delete(runId);
  }
}
