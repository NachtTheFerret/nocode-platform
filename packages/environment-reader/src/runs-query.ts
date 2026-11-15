import { REVISION_3_CONDITIONS, type runConditionsSchema } from "@repo/schemas";
import type { z } from "zod";

/**
 * Whether a filter asks what only revision 3 reads: several workflows or statuses, a condition
 * after them, a sort. An older project would answer as if unasked: the platform asks first.
 */
export function needsRevision3(
  query: z.output<typeof runConditionsSchema> & { sort?: string; order?: string },
) {
  return (
    REVISION_3_CONDITIONS.some((name) => query[name] !== undefined) ||
    query.sort !== undefined ||
    query.order !== undefined ||
    (query.workflow ?? "").includes(",") ||
    (query.status ?? "").includes(",")
  );
}

/** A query as the admin API reads it: its values given, as strings. */
export const asQuery = (query: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(query)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => [name, String(value)]),
  );
