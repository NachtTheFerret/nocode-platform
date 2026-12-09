import type { EnvironmentProblem } from "@repo/schemas";

/** Why the platform could not read an environment: the API answers 502, with the problem. */
export class EnvironmentError extends Error {
  constructor(
    readonly problem: EnvironmentProblem,
    message: string,
  ) {
    super(message);
    this.name = "EnvironmentError";
  }
}

/**
 * A request the reader does not relay: nothing at what was asked (404), a request the admin API
 * refuses (400), a write it does not make in this environment (403), or one of the test mode its
 * state refuses (409: a run that is not stopped, a test mode that is not open). The API answers it
 * with this status and message.
 */
export class RelayRefusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "RelayRefusal";
  }
}
