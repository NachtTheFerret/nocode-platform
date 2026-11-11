import { retryUnlessEnvironment } from "#src/lib/runs";

// How often the console reads again what moves, in one place: the sidebar, the home page and the
// overview read an environment at the same pace, so that their numbers agree.

export const POLL_MS = {
  /** How an environment is doing, its engine, its workflows and its last failures. */
  environment: 10_000,
  /** A run that is not finished, and its steps, while its tab is visible. */
  run: 2_000,
} as const;

/** How long a mark of what an action did stays: a copied check, a changed row. */
export const FEEDBACK_MS = 1500;

/** The options of a query of an environment read at its pace: retried unless it refused. */
export const environmentQuery = {
  refetchInterval: POLL_MS.environment,
  retry: retryUnlessEnvironment,
};
