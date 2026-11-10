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
import { type Admin, RUN_STATUSES } from "@repo/workflow/admin";
import { toResponse } from "@repo/workflow/runtime";
import { z } from "zod";

import { AdminKeyGuard } from "#src/admin/admin.guard";

export const ADMIN = Symbol("ADMIN");

const instant = z.iso.datetime({ offset: true }).nullable();
/** What a run or a step holds, as plain JSON: a date as its ISO string, a bigint as its digits. */
const value = z.unknown();
const runStatus = z.enum(RUN_STATUSES);

const workflowSchema = z.object({
  slug: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  currentVersion: z.int(),
  versions: z.array(
    z.object({ version: z.int(), status: z.string(), trigger: z.string(), createdAt: instant }),
  ),
  runs: z.partialRecord(runStatus, z.int()),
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
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const runsResponse = z
  .object({ runs: z.array(runSummary), next: z.uuid().nullable() })
  .meta({ id: "AdminRuns" });

const runResponse = runSummary
  .extend({
    input: value,
    output: value,
    error: value,
    leaseUntil: instant,
    steps: z.array(
      z.object({
        key: z.string(),
        kind: z.string(),
        status: z.string(),
        attempts: z.int(),
        wakeAt: instant,
        startedAt: instant,
        finishedAt: instant,
      }),
    ),
    truncated: z.boolean(),
  })
  .meta({ id: "AdminRun" });

const stepResponse = z
  .object({
    key: z.string(),
    kind: z.string(),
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

const runParams = z.object({ id: z.uuid() });
const stepParams = z.object({ id: z.uuid(), key: z.string().min(1) });

/**
 * The runs of the project, for the no-code tool or any client of its own: every API of the project
 * reads them all, as they share the database. Version 1 only reads.
 */
@ApiTags("admin")
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "No key, or another one than ADMIN_API_KEY" })
@ApiNotFoundResponse({ description: "No such run or step, or no ADMIN_API_KEY: closed" })
@UseGuards(AdminKeyGuard)
@Controller("admin/v1")
export class AdminController {
  constructor(@Inject(ADMIN) private readonly admin: Admin) {}

  @Get("workflows")
  @SerializeOptions({ schema: workflowsResponse })
  @ApiOkResponse({ standardSchema: workflowsResponse })
  async adminListWorkflows() {
    return toResponse({ workflows: await this.admin.workflows() });
  }

  @Get("runs")
  @ApiQuery({ name: "workflow", required: false, schema: { type: "string" } })
  @ApiQuery({ name: "status", required: false, schema: { type: "string", enum: RUN_STATUSES } })
  @ApiQuery({ name: "after", required: false, schema: { type: "string", format: "uuid" } })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: 100 },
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
