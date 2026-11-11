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
import { type Admin, ADMIN_FEATURES, MAX_RUNS, RUN_STATUSES } from "@repo/workflow/admin";
import { toResponse } from "@repo/workflow/runtime";
import { z } from "zod";

import { AdminKeyGuard } from "#src/admin/admin.guard";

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
  })
  .meta({ id: "AdminMeta" });

const workflowsQuery = z.object({ counts: z.enum(["all", "active"]).default("all") });

const workflowSchema = z.object({
  slug: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  currentVersion: z.int(),
  versions: z.array(
    z.object({ version: z.int(), status: z.string(), trigger: z.string(), createdAt: instant }),
  ),
  runs: z.partialRecord(runStatus, z.int()),
  counts: z.enum(["all", "active"]),
  recent: z.object({ hours: z.int(), since: instant, runs: z.int(), failed: z.int() }),
  lastRunAt: instant,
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

const stepRole = z.enum(["step", "sleep", "wait", "emit", "undo"]);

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
    steps: z.array(
      z.object({
        key: z.string(),
        kind: z.string(),
        role: stepRole,
        status: z.string(),
        attempts: z.int(),
        wakeAt: instant,
        startedAt: instant,
        finishedAt: instant,
        error: z.object({ name: z.string().nullable(), message: z.string().nullable() }).nullable(),
      }),
    ),
    truncated: z.boolean(),
  })
  .meta({ id: "AdminRun" });

const stepResponse = z
  .object({
    key: z.string(),
    kind: z.string(),
    role: stepRole,
    status: z.string(),
    attempts: z.int(),
    input: value,
    output: value,
    error: value,
    wakeAt: instant,
    startedAt: instant,
    finishedAt: instant,
    event: z.string().nullable(),
    match: value,
    matchedOccurrenceId: z.uuid().nullable(),
  })
  .meta({ id: "AdminStep" });

const engineResponse = z
  .object({
    now: instant,
    outbox: z.object({ pending: z.int(), oldest: instant }),
    overdue: z.object({ seconds: z.number(), runs: z.int(), oldest: instant }),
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
  constructor(@Inject(ADMIN) private readonly admin: Admin) {}

  /** The revision, what it adds, its limits, and the clock of Postgres. */
  @Get("meta")
  @SerializeOptions({ schema: metaResponse })
  @ApiOkResponse({ standardSchema: metaResponse })
  async adminReadMeta() {
    return toResponse(await this.admin.meta());
  }

  /** `counts=active` counts the runs that are not finished only: cheap on a big table. */
  @Get("workflows")
  @ApiQuery({
    name: "counts",
    required: false,
    schema: { type: "string", enum: ["all", "active"], default: "all" },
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
