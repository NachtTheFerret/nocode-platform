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
  "runs.filters",
  "runs.facets",
  // Revision 4: the git branch of the code that runs, in development.
  "meta.branch",
  // Revision 5: the test mode, in development (`meta.test`, `/admin/v1/test`).
  "test",
  // Revision 6: the data, the tables of the code read and written (`/admin/v1/tables`).
  "tables",
  // Revision 7: the values a column takes, where its code lists them (an enum).
  "tables.values",
] as const;
export type AdminFeature = (typeof ADMIN_FEATURES)[number];

/** What revision 3 sorts the runs by: when they started, or how long they lasted. */
export const RUN_SORTS = ["createdAt", "duration"] as const;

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
  /** Revision 4: the git branch of the code that runs, in development (Local); none otherwise. */
  branch: z.string().nullable().optional(),
  /** Revision 5: whether its test mode is open: in development only. */
  test: z.boolean().optional(),
  /** Revision 5: when the process started; the breakpoints of the test mode go with it. */
  startedAt: z.iso.datetime({ offset: true }).optional(),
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

/** Several values of a query parameter, with commas: `status=failed,running`. */
const commaList = <Item extends z.ZodType>(item: Item) =>
  z
    .string()
    .refine(
      (value) => value.split(",").every((part) => part !== "" && item.safeParse(part).success),
      "Des valeurs séparées par des virgules",
    );

/**
 * Which runs, as the platform takes them and relays them as they are: revision 3 adds several
 * workflows and statuses, and every condition after `status`. Each value stays a string.
 */
export const runConditionsSchema = z.object({
  /** One slug, or several with commas. */
  workflow: commaList(z.string()).optional(),
  /** One status, or several with commas. */
  status: commaList(runStatusSchema).optional(),
  version: z
    .string()
    .regex(/^[1-9]\d{0,8}$/, "Un numéro de version")
    .optional(),
  /** Started at this instant or after. */
  from: z.iso.datetime({ offset: true }).optional(),
  /** Started before this instant. */
  to: z.iso.datetime({ offset: true }).optional(),
  /** In milliseconds, from its start to its end or to now. */
  minDuration: z
    .string()
    .regex(/^\d{1,12}$/, "Des millisecondes")
    .optional(),
  maxDuration: z
    .string()
    .regex(/^\d{1,12}$/, "Des millisecondes")
    .optional(),
  /** Words of its error, whatever their case. */
  error: z.string().trim().min(1).max(200).optional(),
  /** It has a step of this key. */
  step: z.string().min(1).max(500).optional(),
  /** Words of its input, whatever their case. */
  input: z.string().trim().min(1).max(200).optional(),
});

/** What only revision 3 reads: asked of an older project, the platform says to regenerate it. */
export const REVISION_3_CONDITIONS = [
  "version",
  "from",
  "to",
  "minDuration",
  "maxDuration",
  "error",
  "step",
  "input",
] as const;

/** Revision 3: how many runs a filter keeps, by status, by workflow and by version. */
export const adminRunFacetsSchema = z.object({
  status: z.partialRecord(runStatusSchema, z.int()),
  workflow: z.record(z.string(), z.int()),
  version: z.record(z.string(), z.int()),
});
export type AdminRunFacets = z.infer<typeof adminRunFacetsSchema>;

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

// Revision 5: the test mode of a project in development (Local), which the console calls from the
// browser.

/** A breakpoint: before the step of this key (`shipping.label`) of the workflow. */
export const adminBreakpointSchema = z.object({
  workflow: z.string().min(1).max(200),
  step: z.string().min(1).max(500),
});
export const adminTestBreakpointsSchema = z.object({ breakpoints: z.array(adminBreakpointSchema) });

/** A run started, or an emission recorded, by the test mode. */
export const adminTestCreatedSchema = z.object({ id: z.uuid() });

/** An emission of the project: from a run (`sourceRunId`), or from outside the engine. */
export const adminEmissionSchema = z.object({
  id: z.uuid(),
  seq: z.int(),
  event: z.string(),
  payload: z.unknown(),
  sourceRunId: z.uuid().nullable(),
  sourceStepKey: z.string().nullable(),
  createdAt: instant,
  dispatchedAt: instant,
});
export const adminTestEmissionsSchema = z.object({
  emissions: z.array(adminEmissionSchema),
  /** The `seq` to ask after for the next ones. */
  last: z.int().nullable(),
});

/** What a route of the app answered to « Envoyer la requête ». */
export const adminTestAnswerSchema = z.object({
  status: z.int(),
  contentType: z.string().nullable(),
  body: z.string(),
  truncated: z.boolean(),
  ms: z.int(),
});

export type AdminBreakpoint = z.infer<typeof adminBreakpointSchema>;
export type AdminEmission = z.infer<typeof adminEmissionSchema>;
export type AdminTestAnswer = z.infer<typeof adminTestAnswerSchema>;

/** Revision 6: how a filter of the rows compares a column with its value. */
export const ROW_FILTER_OPS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "contains",
  "null",
  "notNull",
] as const;
export type RowFilterOp = (typeof ROW_FILTER_OPS)[number];

/** Revision 6: at most this many rows in a page, or deleted at once. */
export const MAX_ROWS = 100;

export const adminTableColumnSchema = z.object({
  name: z.string(),
  /** Its type in Postgres: `uuid`, `integer`, `timestamp with time zone`… */
  type: z.string(),
  notNull: z.boolean(),
  hasDefault: z.boolean(),
  primaryKey: z.boolean(),
  /**
   * Revision 7: the values it takes, where its code lists them (`pgEnum`, `text({ enum })`). The
   * list is the code's: Postgres keeps it only for a `pgEnum`.
   */
  values: z.array(z.string()).optional(),
});

export const adminTableSchema = z.object({
  name: z.string(),
  columns: z.array(adminTableColumnSchema),
  /** The columns of its primary key: none, and its rows are read only. */
  primaryKey: z.array(z.string()),
  foreignKeys: z.array(
    z.object({
      columns: z.array(z.string()),
      table: z.string(),
      foreignColumns: z.array(z.string()),
    }),
  ),
});

/** Revision 6: the tables of the code of the project, and whether their rows may be written. */
export const adminTablesSchema = z.object({
  writes: z.boolean(),
  tables: z.array(adminTableSchema),
});

/** A row as plain JSON, by column: a date as text, a bigint as its digits. */
export const adminRowValuesSchema = z.record(z.string(), z.unknown());

export const adminRowsSchema = z.object({
  rows: z.array(adminRowValuesSchema),
  /** How many rows the filters keep, in all the pages. */
  total: z.int().min(0),
});

export const adminRowSchema = z.object({ row: adminRowValuesSchema });

export const adminDeletedSchema = z.object({ deleted: z.int().min(0) });

export const rowFilterSchema = z.object({
  column: z.string().min(1),
  op: z.enum(ROW_FILTER_OPS),
  value: z.unknown().optional(),
});

export type AdminTables = z.infer<typeof adminTablesSchema>;
export type AdminTable = z.infer<typeof adminTableSchema>;
export type AdminRows = z.infer<typeof adminRowsSchema>;
export type RowFilter = z.infer<typeof rowFilterSchema>;

/** Revision 6: at most this many filters on a page of rows. */
export const MAX_ROW_FILTERS = 20;

/** The name of a table of the code, as a path of the platform carries it. */
export const tableNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_$]{0,62}$/, "The name of a table of the code");

/** Whether `text` is a list of filters of the rows in JSON, as the admin API reads it. */
function isFilterList(text: string) {
  try {
    return z.array(rowFilterSchema).max(MAX_ROW_FILTERS).safeParse(JSON.parse(text)).success;
  } catch {
    return false;
  }
}

/** Revision 6: what the platform asks of a page of rows, which it relays as it is. */
export const rowsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_ROWS).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  sort: z.string().min(1).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  /** The filters, all kept, as JSON: `[{"column":"status","op":"eq","value":"paid"}]`. */
  filter: z
    .string()
    .refine(isFilterList, `A JSON list of at most ${MAX_ROW_FILTERS} filters`)
    .optional(),
});
export type RowsQuery = z.infer<typeof rowsQuerySchema>;

/** The most rows one request deletes: a page of them. */
export const MAX_DELETED_ROWS = MAX_ROWS;

/** The values of the columns of a primary key, which name a row: at least one. */
const rowKeySchema = adminRowValuesSchema.refine(
  (key) => Object.keys(key).length > 0,
  "The values of the primary key of a row",
);

/** A row to add, by column: a column left out takes its default. */
export const insertRowSchema = z.object({ values: adminRowValuesSchema });

/** A row to change, named by its primary key, and the new values of some of its columns. */
export const updateRowSchema = z.object({ key: rowKeySchema, values: adminRowValuesSchema });

/** The rows to delete, each named by its primary key. */
export const deleteRowsSchema = z.object({
  keys: z.array(rowKeySchema).min(1).max(MAX_DELETED_ROWS),
});

export type InsertRow = z.infer<typeof insertRowSchema>;
export type UpdateRow = z.infer<typeof updateRowSchema>;
export type DeleteRows = z.infer<typeof deleteRowsSchema>;
