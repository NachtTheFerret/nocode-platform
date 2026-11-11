import {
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
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import {
  type Admin,
  ADMIN_FEATURES,
  MAX_RUNS,
  RUN_STATUSES,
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

const workflowsQuery = z.object({ counts: z.enum(WORKFLOW_COUNTS).default("all") });

const workflowSchema = z.object({
  slug: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  currentVersion: z.int(),
  versions: z.array(
    z.object({ version: z.int(), status: z.string(), trigger: z.string(), createdAt: instant }),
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
const runsQuery = z.object({
  workflow: z.string().optional(),
  status: runStatus.optional(),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_RUNS).default(50),
});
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
  wakeAt: instant,
  startedAt: instant,
  finishedAt: instant,
  error: z.object({ name: z.string().nullable(), message: z.string().nullable() }).nullable(),
});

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

  /** `counts=active` counts the runs that are not finished only: cheap on a big table. */
  @Get("workflows")
  @ApiQuery({
    name: "counts",
    required: false,
    schema: { type: "string", enum: [...WORKFLOW_COUNTS], default: "all" },
  })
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
  @ApiQuery({ name: "workflow", required: false, schema: { type: "string" } })
  @ApiQuery({ name: "status", required: false, schema: { type: "string", enum: RUN_STATUSES } })
  @ApiQuery({ name: "after", required: false, schema: { type: "string", format: "uuid" } })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: MAX_RUNS },
  })
  @SerializeOptions({ schema: runsResponse })
  @ApiOkResponse({ standardSchema: runsResponse })
  async adminListRuns(@Query({ schema: runsQuery }) query: z.output<typeof runsQuery>) {
    return toResponse(await this.admin.runs(query));
  }

  @Get("runs/:id")
  @ApiParam({ name: "id", required: true, schema: { type: "string", format: "uuid" } })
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
  @ApiParam({ name: "id", required: true, schema: { type: "string", format: "uuid" } })
  @ApiParam({ name: "key", required: true, schema: { type: "string" } })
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
