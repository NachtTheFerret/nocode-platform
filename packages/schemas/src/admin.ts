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

/**
 * What each revision of version 1 adds, by name: revision 1, then revision 2. A project of
 * revision 0 has no `meta`: it knows none of them, and would answer a request for one as if it
 * had not been made.
 */
export const ADMIN_FEATURES = [
  "meta",
  "workflows.counts",
  "runs.detail",
  "engine",
  "meta.app",
  "app",
  "workflows.lastFailedAt",
  "engine.overdue.workflows",
] as const;
export type AdminFeature = (typeof ADMIN_FEATURES)[number];

export const adminMetaSchema = z.object({
  api: z.literal("admin"),
  version: z.literal(1),
  revision: z.int().min(0),
  /** Names this platform does not know yet are kept as they are: a newer project may add some. */
  features: z.array(z.string()),
  limits: z.object({ runs: z.int(), steps: z.int() }),
  now: instant,
  /** Revision 2: which app of the project answers, by its id in the definition. */
  app: z.object({ id: z.string() }).optional(),
});

/** A step of the journal for an operator: a compensation and an emission are not steps of the flow. */
export const STEP_ROLES = ["step", "sleep", "wait", "emit", "undo"] as const;
export const stepRoleSchema = z.enum(STEP_ROLES);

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
      // Revision 1.
      counts: z.enum(["all", "active"]).optional(),
      // The runs started in the last `hours`, and those that failed in them, whenever they started.
      recent: z
        .object({ hours: z.int(), since: instant, runs: z.int(), failed: z.int() })
        .optional(),
      lastRunAt: instant.optional(),
      // Revision 2: when a run of it last failed, however long ago.
      lastFailedAt: instant.optional(),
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
  // Revision 1.
  role: stepRoleSchema.optional(),
  error: z.object({ name: z.string().nullable(), message: z.string().nullable() }).nullish(),
});

export const adminRunSchema = adminRunSummarySchema.extend({
  input: value,
  output: value,
  error: value,
  leaseUntil: instant,
  steps: z.array(adminStepSummarySchema),
  truncated: z.boolean(),
  // Revision 1.
  leaseOwner: z.string().nullish(),
  idempotencyKey: z.string().nullish(),
  trigger: z
    .object({ occurrenceId: z.uuid(), event: z.string().nullable(), at: instant })
    .nullish(),
  /** The clock of Postgres when it was read: what delays are counted against. */
  now: instant.optional(),
});

export const adminStepSchema = adminStepSummarySchema.extend({
  input: value,
  output: value,
  error: value,
  event: z.string().nullable(),
  match: value,
  matchedOccurrenceId: z.uuid().nullable(),
});

/** Revision 1: how the engine is doing. */
export const adminEngineSchema = z.object({
  now: instant,
  outbox: z.object({ pending: z.int(), oldest: instant }),
  overdue: z.object({
    seconds: z.number(),
    runs: z.int(),
    oldest: instant,
    // Revision 2: the same runs by workflow, every one: the parts add up to `runs`.
    workflows: z.array(z.object({ slug: z.string(), runs: z.int(), oldest: instant })).optional(),
  }),
  leases: z.object({ running: z.int(), expired: z.int() }),
  workers: z.array(z.object({ worker: z.string(), running: z.int() })),
  openWaits: z.int(),
});

/**
 * Revision 2, `GET /admin/v1/app`: which app answers, the workflows it runs (those run in a
 * request too) and the versions it keeps, what starts them, what they emit and wait for, and the
 * events it knows. A trigger the platform does not know yet is kept as it is, by its type.
 */
export const adminAppSchema = z.object({
  id: z.string(),
  port: z.int(),
  serves: z.object({ root: z.boolean(), modules: z.array(z.string()) }),
  workflows: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      version: z.int(),
      /** Its documentation, in Markdown; none before the definition gave one. */
      description: z.string().nullable().optional(),
      /** The module of the definition it is filed in (`orders/shipping`); none at the root. */
      module: z.string().nullable().optional(),
      inRequest: z.boolean(),
      versions: z.array(
        z.object({
          version: z.int(),
          trigger: z.object({
            type: z.string(),
            method: z.string().optional(),
            path: z.string().optional(),
            event: z.string().optional(),
          }),
          emits: z.array(z.string()),
          waits: z.array(z.string()),
        }),
      ),
    }),
  ),
  events: z.array(z.object({ name: z.string(), label: z.string().nullable() })),
});

export type AdminMeta = z.infer<typeof adminMetaSchema>;
export type AdminApp = z.infer<typeof adminAppSchema>;
export type AdminEngine = z.infer<typeof adminEngineSchema>;
export type StepRole = z.infer<typeof stepRoleSchema>;
export type AdminWorkflows = z.infer<typeof adminWorkflowsSchema>;
export type AdminRuns = z.infer<typeof adminRunsSchema>;
export type AdminRun = z.infer<typeof adminRunSchema>;
export type AdminStep = z.infer<typeof adminStepSchema>;
