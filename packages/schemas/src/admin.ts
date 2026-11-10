import { z } from "zod";

// The admin API every generated project serves (`/admin/v1`), as the platform reads it: what it
// checks of each answer before it relays it. check-project runs these schemas against the answers
// of a real generated project, so that the two never drift apart.

const instant = z.iso.datetime({ offset: true }).nullable();
/** What a run or a step holds, as plain JSON: a date as its ISO string, a bigint as its digits. */
const value = z.unknown();

export const RUN_STATUSES = [
  "pending",
  "running",
  "sleeping",
  "waiting",
  "paused",
  "completed",
  "failed",
  "cancelled",
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

/** The statuses after which a run never changes again. */
export const FINAL_STATUSES: readonly RunStatus[] = ["completed", "failed", "cancelled"];

export const adminWorkflowsSchema = z.object({
  workflows: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      enabled: z.boolean(),
      currentVersion: z.int(),
      versions: z.array(
        z.object({ version: z.int(), status: z.string(), trigger: z.string(), createdAt: instant }),
      ),
      runs: z.partialRecord(runStatusSchema, z.int()),
    }),
  ),
});

export const adminRunSummarySchema = z.object({
  id: z.uuid(),
  workflow: z.string(),
  version: z.int(),
  status: runStatusSchema,
  createdAt: instant,
  finishedAt: instant,
  wakeAt: instant,
});

export const adminRunsSchema = z.object({
  runs: z.array(adminRunSummarySchema),
  next: z.uuid().nullable(),
});

export const adminStepSummarySchema = z.object({
  key: z.string(),
  kind: z.string(),
  status: z.string(),
  attempts: z.int(),
  wakeAt: instant,
  startedAt: instant,
  finishedAt: instant,
});

export const adminRunSchema = adminRunSummarySchema.extend({
  input: value,
  output: value,
  error: value,
  leaseUntil: instant,
  steps: z.array(adminStepSummarySchema),
  truncated: z.boolean(),
});

export const adminStepSchema = adminStepSummarySchema.extend({
  input: value,
  output: value,
  error: value,
  event: z.string().nullable(),
  match: value,
  matchedOccurrenceId: z.uuid().nullable(),
});

export type AdminWorkflows = z.infer<typeof adminWorkflowsSchema>;
export type AdminRuns = z.infer<typeof adminRunsSchema>;
export type AdminRun = z.infer<typeof adminRunSchema>;
export type AdminStep = z.infer<typeof adminStepSchema>;
