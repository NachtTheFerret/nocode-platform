/** A refusal the workflow decides, with the status an HTTP workflow answers with. */
export class WorkflowError extends Error {
  readonly status: number;

  // A sentence, as the client of the app reads it when the workflow says no more (test of
  // 2026-12-13, J20).
  constructor(status: number, message = `The workflow refused the request (status ${status}).`) {
    super(message);
    this.name = "WorkflowError";
    this.status = status;
  }
}

/**
 * Once a statement failed, Postgres refuses the rest of the transaction: what the function of a
 * step caught is no longer a failure the engine can tell from its own. Gives the failure to report
 * for the step, if `error` is that refusal.
 */
export function swallowedStatement(error: unknown): Error | undefined {
  return (error as { cause?: { code?: string } }).cause?.code === "25P02"
    ? new Error("The step swallowed a failed statement: its transaction is aborted")
    : undefined;
}
