import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Query,
  SerializeOptions,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import {
  type Admin,
  ADMIN_FEATURES,
  MAX_RUNS,
  MAX_STAT_ROWS,
  RUN_SORTS,
  RUN_STATUSES,
  STAT_BUCKET_NAMES,
  StatWindowError,
  STEP_ROLES,
  WORKFLOW_COUNTS,
} from "@repo/workflow/admin";
import { toResponse } from "@repo/workflow/runtime";
import { z } from "zod";

import { AdminKeyGuard } from "#src/admin/admin.guard";
import { describeApp } from "#src/admin/app-description";
import { IDENTITY } from "#src/identity";
import { WORKFLOW_CATALOG, type WorkflowCatalog } from "#src/workflows/workflows.module";

export const ADMIN = Symbol("ADMIN");

const instant = z.iso.datetime({ offset: true }).nullable();
/** What a run or a step holds, as plain JSON: a date as its ISO string, a bigint as its digits. */
const value = z.unknown();
const runStatus = z.enum(RUN_STATUSES);

const metaResponse = z
  .object({
    api: z.literal("admin"),
    version: z.literal(1),
    revision: z.int(),
    features: z.array(z.enum(ADMIN_FEATURES)),
    limits: z.object({ runs: z.int(), steps: z.int() }),
    now: instant,
    /** Revision 2: which app of the project answers. */
    app: z.object({ id: z.string() }),
    /** Revision 4: the git branch of the code that runs, in development; none in production. */
    branch: z.string().nullable(),
    /** Revision 11: the commit of the code that runs: APP_COMMIT, or read with git in development. */
    commit: z.string().nullable(),
    /** Revision 5: whether the test mode is open (`/admin/v1/test`): in development, or on. */
    test: z.boolean(),
    /** Revision 5: when this process started; the breakpoints of the test mode go with it. */
    startedAt: z.iso.datetime({ offset: true }),
    /**
     * Revision 9: which process answers, as its telemetry names it (`service.instance.id`):
     * behind a load balancer, each instance measures and logs its own.
     */
    instance: z.object({ id: z.string() }),
  })
  .meta({ id: "AdminMeta" });

/** Revision 2: the app, its workflows and its events, in names. */
const appResponse = z
  .object({
    id: z.string(),
    port: z.int(),
    serves: z.object({ root: z.boolean(), modules: z.array(z.string()) }),
    workflows: z.array(
      z.object({
        slug: z.string(),
        name: z.string(),
        version: z.int(),
        /** Its documentation, in Markdown, as its current version gives it. */
        description: z.string().nullable(),
        /** The module of the definition it is filed in (`orders/shipping`); none at the root. */
        module: z.string().nullable(),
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
  })
  .meta({ id: "AdminApp" });

/**
 * Revision 12: the processes of every app of the project, from wf.instances. A process runs while
 * it was seen within the last 30 s; its description is what `GET /admin/v1/app` said of its code.
 */
const instancesResponse = z
  .object({
    now: instant,
    instances: z.array(
      z.object({
        id: z.string(),
        app: z.string(),
        commit: z.string().nullable(),
        description: value,
        startedAt: z.iso.datetime({ offset: true }),
        seenAt: z.iso.datetime({ offset: true }),
        running: z.boolean(),
      }),
    ),
  })
  .meta({ id: "AdminInstances" });

const workflowsQuery = z.object({ counts: z.enum(WORKFLOW_COUNTS).default("all") });

const workflowSchema = z.object({
  slug: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  currentVersion: z.int(),
  versions: z.array(
    z.object({
      version: z.int(),
      status: z.string(),
      trigger: z.string(),
      createdAt: instant,
      unfinished: z.int(),
    }),
  ),
  runs: z.partialRecord(runStatus, z.int()),
  counts: z.enum(WORKFLOW_COUNTS),
  recent: z.object({ hours: z.int(), since: instant, runs: z.int(), failed: z.int() }),
  lastRunAt: instant,
  lastFailedAt: instant,
});
const workflowsResponse = z
  .object({ workflows: z.array(workflowSchema) })
  .meta({ id: "AdminWorkflows" });

const runSummary = z.object({
  id: z.uuid(),
  workflow: z.string(),
  version: z.int(),
  status: runStatus,
  createdAt: instant,
  finishedAt: instant,
  wakeAt: instant,
});
/** Several values of a query parameter, written with commas: `status=failed,running`. */
const listOf = <Item extends z.ZodType>(item: Item) =>
  z.string().transform((value, ctx) => {
    const parsed = z
      .array(item)
      .min(1)
      .safeParse(value.split(",").filter((part) => part !== ""));
    if (!parsed.success) {
      ctx.addIssue({ code: "custom", message: "One value, or several with commas" });
      return z.NEVER;
    }
    return parsed.data;
  });
const at = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const milliseconds = z.coerce.number().int().min(0);
const words = z.string().trim().min(1).max(200);

/**
 * Which runs (revision 3: several workflows and statuses, and every other condition). OpenAPI
 * says its parameters from it, with the description of each.
 */
const conditionsQuery = z.object({
  workflow: listOf(z.string().min(1))
    .optional()
    .meta({ description: "One slug, or several with commas" }),
  status: listOf(runStatus)
    .optional()
    .meta({ description: `One status, or several with commas: ${RUN_STATUSES.join(", ")}` }),
  version: z.coerce.number().int().min(1).optional(),
  from: at.optional().meta({ description: "Started at this instant or after" }),
  to: at.optional().meta({ description: "Started before this instant" }),
  minDuration: milliseconds
    .optional()
    .meta({ description: "In milliseconds, to its end or to now" }),
  maxDuration: milliseconds.optional(),
  error: words.optional().meta({ description: "Words of its error, whatever their case" }),
  step: z.string().min(1).max(500).optional().meta({ description: "It has a step of this key" }),
  input: words.optional().meta({ description: "Words of its input, whatever their case" }),
});
const runsQuery = conditionsQuery.extend({
  sort: z.enum(RUN_SORTS).default("createdAt"),
  order: z.enum(["asc", "desc"]).default("desc"),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_RUNS).default(50),
});
const facetsResponse = z
  .object({
    status: z.partialRecord(runStatus, z.int()),
    workflow: z.record(z.string(), z.int()),
    version: z.record(z.string(), z.int()),
  })
  .meta({ id: "AdminRunFacets" });

const runsResponse = z
  .object({ runs: z.array(runSummary), next: z.uuid().nullable() })
  .meta({ id: "AdminRuns" });

/** A step in the timeline of a run: what it is, where it stands, and how it failed, in short. */
const stepSummary = z.object({
  key: z.string(),
  kind: z.string(),
  role: z.enum(STEP_ROLES),
  status: z.string(),
  attempts: z.int(),
  /** Revision 19: how many times it was started again after its app was cut in it. */
  interruptions: z.int(),
  wakeAt: instant,
  startedAt: instant,
  finishedAt: instant,
  error: z.object({ name: z.string().nullable(), message: z.string().nullable() }).nullable(),
});

/** Another run, as one names it: the one it relaunches, or the one whose turn it is. */
const runNamed = z.object({ id: z.uuid(), status: runStatus, createdAt: instant });

/**
 * A run whole. What is not declared here is taken out of the answer: `actions.test.ts` holds it to
 * all that the engine reads.
 */
const runResponse = runSummary
  .extend({
    input: value,
    output: value,
    error: value,
    leaseUntil: instant,
    leaseOwner: z.string().nullable(),
    idempotencyKey: z.string().nullable(),
    trigger: z
      .object({ occurrenceId: z.uuid(), event: z.string().nullable(), at: instant })
      .nullable(),
    now: instant,
    steps: z.array(stepSummary),
    truncated: z.boolean(),
    /** Revision 16: its retries, the oldest first, with the steps each started again. */
    retries: z.array(
      z.object({
        at: z.iso.datetime({ offset: true }),
        steps: z.array(
          stepSummary.pick({
            key: true,
            attempts: true,
            startedAt: true,
            finishedAt: true,
            error: true,
          }),
        ),
      }),
    ),
    /** Revision 17: the run it was relaunched from, and those relaunched from it. */
    relaunchOf: z.uuid().nullable(),
    relaunches: z.array(runNamed),
    /** Revision 18: the turn it waits for, when its workflow runs one at a time. */
    turn: z.object({ value: z.string(), behind: runNamed.nullable() }).nullable(),
  })
  .meta({ id: "AdminRun" });

/** One step whole: its summary, with its error as it was thrown rather than in short. */
const stepResponse = stepSummary
  .omit({ error: true })
  .extend({
    input: value,
    output: value,
    error: value,
    event: z.string().nullable(),
    match: value,
    matchedOccurrenceId: z.uuid().nullable(),
  })
  .meta({ id: "AdminStep" });

const engineResponse = z
  .object({
    now: instant,
    outbox: z.object({ pending: z.int(), oldest: instant }),
    overdue: z.object({
      seconds: z.number(),
      runs: z.int(),
      oldest: instant,
      workflows: z.array(z.object({ slug: z.string(), runs: z.int(), oldest: instant })),
    }),
    leases: z.object({ running: z.int(), expired: z.int() }),
    workers: z.array(z.object({ worker: z.string(), running: z.int() })),
    openWaits: z.int(),
  })
  .meta({ id: "AdminEngine" });

/**
 * Revision 8: the window of the statistics. Its buckets start at `from`: a client that wants them
 * on its own hours or days gives a `from` on one of them.
 */
const statsQuery = z.object({
  from: at.meta({ description: "Where the window starts, and its first bucket" }),
  to: at.optional().meta({ description: "Where it ends: now when not given" }),
  bucket: z.enum(STAT_BUCKET_NAMES).default("1h"),
  workflow: listOf(z.string().min(1))
    .optional()
    .meta({ description: "One slug, or several with commas" }),
});
const rankedStatsQuery = statsQuery.extend({
  limit: z.coerce.number().int().min(1).max(MAX_STAT_ROWS).default(10),
});
const stepStatsQuery = rankedStatsQuery.omit({ bucket: true });

const statWindow = {
  from: instant,
  to: instant,
  bucket: z.enum(STAT_BUCKET_NAMES),
  /** Where each bucket starts, from `from` on. */
  buckets: z.array(instant),
};
/** One value per bucket, in the order of `buckets`. */
const perBucket = z.array(z.int());
const percentiles = z.object({
  p50: z.int().nullable(),
  p95: z.int().nullable(),
  p99: z.int().nullable(),
});
const percentilesPerBucket = z.object({
  p50: z.array(z.int().nullable()),
  p95: z.array(z.int().nullable()),
  p99: z.array(z.int().nullable()),
});

const runStatsResponse = z
  .object({
    ...statWindow,
    workflows: z.array(
      z.object({
        slug: z.string(),
        completed: perBucket,
        failed: perBucket,
        cancelled: perBucket,
        unfinished: perBucket,
      }),
    ),
  })
  .meta({ id: "AdminRunStats" });

const durationStatsResponse = z
  .object({
    ...statWindow,
    runs: perBucket,
    total: percentilesPerBucket,
    active: percentilesPerBucket,
    overall: z.object({ runs: z.int(), total: percentiles, active: percentiles }),
  })
  .meta({ id: "AdminDurationStats" });

const stepStatsResponse = z
  .object({
    from: instant,
    to: instant,
    steps: z.array(
      z.object({
        workflow: z.string(),
        step: z.string(),
        count: z.int(),
        runs: z.int(),
        p50: z.int().nullable(),
        p95: z.int().nullable(),
        p99: z.int().nullable(),
        max: z.int().nullable(),
      }),
    ),
  })
  .meta({ id: "AdminStepStats" });

const errorStatsResponse = z
  .object({
    ...statWindow,
    failed: z.int(),
    groups: z.int(),
    errors: z.array(
      z.object({
        workflow: z.string(),
        step: z.string().nullable(),
        name: z.string(),
        message: z.string(),
        runs: z.int(),
        first: instant,
        last: instant,
        series: perBucket,
      }),
    ),
  })
  .meta({ id: "AdminErrorStats" });

/** A window the statistics refuse is the client's mistake: a 400 that says why. */
async function statsOf<T>(read: () => Promise<T>) {
  try {
    return toResponse(await read());
  } catch (error) {
    if (error instanceof StatWindowError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}

const runParams = z.object({ id: z.uuid() });
const stepParams = z.object({ id: z.uuid(), key: z.string().min(1) });

/**
 * The runs of the project, for the no-code tool or any client of its own: every API of the project
 * reads them all, as they share the database. Version 1 only reads; its revisions only add, and
 * `meta` says which one this is.
 */
@ApiTags("admin")
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "No key, or another one than ADMIN_API_KEY" })
@ApiNotFoundResponse({ description: "No such run or step, or no ADMIN_API_KEY: closed" })
@UseGuards(AdminKeyGuard)
@Controller("admin/v1")
export class AdminController {
  constructor(
    @Inject(ADMIN) private readonly admin: Admin,
    @Inject(WORKFLOW_CATALOG) private readonly catalog: WorkflowCatalog,
  ) {}

  /** The revision, what it adds, its limits, and the clock of Postgres. */
  @Get("meta")
  @SerializeOptions({ schema: metaResponse })
  @ApiOkResponse({ standardSchema: metaResponse })
  async adminReadMeta() {
    return toResponse(await this.admin.meta());
  }

  /**
   * Which app this is, the workflows it runs (those run in a request too) with what starts them,
   * what they emit and wait for, and the events it knows: what the code says, read from no table.
   */
  @Get("app")
  @SerializeOptions({ schema: appResponse })
  @ApiOkResponse({ standardSchema: appResponse })
  adminReadApp() {
    return describeApp(IDENTITY, this.catalog);
  }

  /** Revision 12: the processes of every app of the project, and whether each still runs. */
  @Get("instances")
  @SerializeOptions({ schema: instancesResponse })
  @ApiOkResponse({ standardSchema: instancesResponse })
  async adminListInstances() {
    return toResponse(await this.admin.instances());
  }

  /** `counts=active` counts the runs that are not finished only: cheap on a big table. */
  @Get("workflows")
  @SerializeOptions({ schema: workflowsResponse })
  @ApiOkResponse({ standardSchema: workflowsResponse })
  async adminListWorkflows(
    @Query({ schema: workflowsQuery }) query: z.output<typeof workflowsQuery>,
  ) {
    return toResponse({ workflows: await this.admin.workflows(query) });
  }

  /** The emissions waiting for the dispatcher, the overdue runs, the leases, the workers. */
  @Get("engine")
  @SerializeOptions({ schema: engineResponse })
  @ApiOkResponse({ standardSchema: engineResponse })
  async adminReadEngine() {
    return toResponse(await this.admin.engine());
  }

  @Get("runs")
  @SerializeOptions({ schema: runsResponse })
  @ApiOkResponse({ standardSchema: runsResponse })
  async adminListRuns(@Query({ schema: runsQuery }) query: z.output<typeof runsQuery>) {
    return toResponse(await this.admin.runs(query));
  }

  /** Revision 3: how many runs a filter keeps by status, workflow and version. */
  @Get("runs/facets")
  @SerializeOptions({ schema: facetsResponse })
  @ApiOkResponse({ standardSchema: facetsResponse })
  async adminRunFacets(
    @Query({ schema: conditionsQuery }) query: z.output<typeof conditionsQuery>,
  ) {
    return toResponse(await this.admin.facets(query));
  }

  /** Revision 8: the runs started in each bucket, by workflow and by how they ended so far. */
  @Get("stats/runs")
  @SerializeOptions({ schema: runStatsResponse })
  @ApiOkResponse({ standardSchema: runStatsResponse })
  adminRunStats(@Query({ schema: statsQuery }) query: z.output<typeof statsQuery>) {
    return statsOf(() => this.admin.runStats(query));
  }

  /** Revision 8: how long the runs of each bucket lasted, in all and without their pauses. */
  @Get("stats/durations")
  @SerializeOptions({ schema: durationStatsResponse })
  @ApiOkResponse({ standardSchema: durationStatsResponse })
  adminDurationStats(@Query({ schema: statsQuery }) query: z.output<typeof statsQuery>) {
    return statsOf(() => this.admin.durationStats(query));
  }

  /** Revision 8: the slowest steps of the code, by their 95th percentile. */
  @Get("stats/steps")
  @SerializeOptions({ schema: stepStatsResponse })
  @ApiOkResponse({ standardSchema: stepStatsResponse })
  adminStepStats(@Query({ schema: stepStatsQuery }) query: z.output<typeof stepStatsQuery>) {
    return statsOf(() => this.admin.stepStats(query));
  }

  /** Revision 8: the failures of the window, grouped by workflow, step and error. */
  @Get("stats/errors")
  @SerializeOptions({ schema: errorStatsResponse })
  @ApiOkResponse({ standardSchema: errorStatsResponse })
  adminErrorStats(@Query({ schema: rankedStatsQuery }) query: z.output<typeof rankedStatsQuery>) {
    return statsOf(() => this.admin.errorStats(query));
  }

  @Get("runs/:id")
  @SerializeOptions({ schema: runResponse })
  @ApiOkResponse({ standardSchema: runResponse })
  async adminReadRun(@Param({ schema: runParams }) { id }: z.output<typeof runParams>) {
    const run = await this.admin.run(id);
    if (!run) {
      throw new NotFoundException("No such run");
    }
    return toResponse(run);
  }

  /** The key of a step is its path (`notify.3.send_mail`): encoded as a URL segment. */
  @Get("runs/:id/steps/:key")
  @SerializeOptions({ schema: stepResponse })
  @ApiOkResponse({ standardSchema: stepResponse })
  async adminReadStep(@Param({ schema: stepParams }) { id, key }: z.output<typeof stepParams>) {
    const step = await this.admin.step(id, key);
    if (!step) {
      throw new NotFoundException("No such step in this run");
    }
    return toResponse(step);
  }
}
