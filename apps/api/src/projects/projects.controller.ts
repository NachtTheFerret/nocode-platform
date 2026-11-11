import {
  applyDecorators,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  SerializeOptions,
  UseFilters,
} from "@nestjs/common";
import {
  ApiBadGatewayResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import {
  adminEngineSchema,
  adminMetaSchema,
  adminRunSchema,
  adminRunsSchema,
  adminStepSchema,
  adminWorkflowsSchema,
  environmentErrorSchema,
  environmentSchema,
  type EnvironmentState,
  environmentStateSchema,
  newEnvironmentSchema,
  newProjectSchema,
  projectSchema,
  projectsSchema,
  RUN_STATUSES,
  runStatusSchema,
} from "@repo/schemas";
import { z } from "zod";

import { AdminClient, EnvironmentError, EnvironmentErrorFilter } from "#src/projects/admin-client";
import { ProjectsService } from "#src/projects/projects.service";

const projectParams = z.object({ projectId: z.uuid() });
const environmentParams = projectParams.extend({ environmentId: z.uuid() });
const runParams = environmentParams.extend({ runId: z.uuid() });
const stepParams = runParams.extend({ key: z.string().min(1) });
const runsQuery = z.object({
  workflow: z.string().optional(),
  status: runStatusSchema.optional(),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const ids = (...names: string[]) =>
  names.map((name) =>
    ApiParam({ name, required: true, schema: { type: "string", format: "uuid" } }),
  );
/** Documented once for every route that reads an environment. */
const readsAnEnvironment = [
  ApiBadGatewayResponse({
    description: "The environment does not answer, refuses the key, or answers otherwise",
    standardSchema: environmentErrorSchema.meta({ id: "EnvironmentError" }),
  }),
  ApiNotFoundResponse({ description: "No such project, environment, run or step" }),
];

/**
 * The projects of the platform, their environments, and what each environment's admin API says
 * of its runs: the platform relays it, with the key it keeps sealed.
 */
@ApiTags("projects")
@UseFilters(EnvironmentErrorFilter)
@Controller("projects")
export class ProjectsController {
  constructor(
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AdminClient) private readonly admin: AdminClient,
  ) {}

  @Get()
  @SerializeOptions({ schema: projectsSchema })
  @ApiOkResponse({ standardSchema: projectsSchema.meta({ id: "Projects" }) })
  async listProjects() {
    return { projects: await this.projects.list() };
  }

  @Post()
  @SerializeOptions({ schema: projectSchema })
  @ApiCreatedResponse({ standardSchema: projectSchema.meta({ id: "Project" }) })
  createProject(@Body({ schema: newProjectSchema }) body: z.output<typeof newProjectSchema>) {
    return this.projects.create(body.name);
  }

  @Delete(":projectId")
  @HttpCode(204)
  @applyDecorators(...ids("projectId"))
  @ApiNoContentResponse({ description: "Removed, with its environments" })
  async deleteProject(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
  ) {
    await this.projects.remove(projectId);
  }

  @Post(":projectId/environments")
  @applyDecorators(...ids("projectId"))
  @SerializeOptions({ schema: environmentSchema })
  @ApiCreatedResponse({ standardSchema: environmentSchema.meta({ id: "Environment" }) })
  @ApiConflictResponse({ description: "The project has an environment of that name" })
  addEnvironment(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: newEnvironmentSchema }) body: z.output<typeof newEnvironmentSchema>,
  ) {
    return this.projects.addEnvironment(projectId, body);
  }

  @Delete(":projectId/environments/:environmentId")
  @HttpCode(204)
  @applyDecorators(...ids("projectId", "environmentId"))
  @ApiNoContentResponse({ description: "Removed: the platform forgets its key" })
  async deleteEnvironment(
    @Param({ schema: environmentParams }) params: z.output<typeof environmentParams>,
  ) {
    await this.projects.removeEnvironment(params.projectId, params.environmentId);
  }

  /** Whether the environment answers, and its runs by status: never a 502, a state. */
  @Get(":projectId/environments/:environmentId/state")
  @applyDecorators(...ids("projectId", "environmentId"))
  @SerializeOptions({ schema: environmentStateSchema })
  @ApiOkResponse({ standardSchema: environmentStateSchema.meta({ id: "EnvironmentState" }) })
  async checkEnvironment(
    @Param({ schema: environmentParams }) params: z.output<typeof environmentParams>,
  ): Promise<EnvironmentState> {
    const target = await this.projects.target(params.projectId, params.environmentId);
    try {
      const meta = await this.admin.meta(target);
      // The home page asks every 10 s: from revision 1, the project counts the active runs only.
      const active = meta.features.includes("workflows.counts");
      const { workflows } = await this.admin.get(target, "workflows", adminWorkflowsSchema, {
        query: active ? { counts: "active" } : {},
      });
      const runs: Partial<Record<(typeof RUN_STATUSES)[number], number>> = {};
      const recent = { hours: 24, runs: 0, failed: 0 };
      for (const workflow of workflows) {
        for (const [status, count] of Object.entries(workflow.runs)) {
          const key = status as (typeof RUN_STATUSES)[number];
          runs[key] = (runs[key] ?? 0) + (count ?? 0);
        }
        if (workflow.recent) {
          recent.hours = workflow.recent.hours;
          recent.runs += workflow.recent.runs;
          recent.failed += workflow.recent.failed;
        }
      }
      // What the project answered, not what its meta promised: a project behind a proxy, or
      // redeployed in between, may answer otherwise.
      const counted = active && workflows.every((workflow) => workflow.counts === "active");
      return {
        state: "up",
        runs,
        counts: counted ? "active" : "all",
        recent: workflows.every((workflow) => workflow.recent) ? recent : null,
        workflows: workflows.length,
        revision: meta.revision,
      };
    } catch (error) {
      if (error instanceof EnvironmentError) {
        return { state: error.problem, message: error.message };
      }
      throw error;
    }
  }

  /** The revision of the admin API the environment serves, and what it adds. */
  @Get(":projectId/environments/:environmentId/meta")
  @applyDecorators(...ids("projectId", "environmentId"), ...readsAnEnvironment)
  @SerializeOptions({ schema: adminMetaSchema })
  @ApiOkResponse({ standardSchema: adminMetaSchema.meta({ id: "AdminMeta" }) })
  async readEnvironmentMeta(
    @Param({ schema: environmentParams }) params: z.output<typeof environmentParams>,
  ) {
    const target = await this.projects.target(params.projectId, params.environmentId);
    return this.admin.meta(target);
  }

  /** Its workflows, with the active runs only from revision 1: the full count reads every run. */
  @Get(":projectId/environments/:environmentId/workflows")
  @applyDecorators(...ids("projectId", "environmentId"), ...readsAnEnvironment)
  @SerializeOptions({ schema: adminWorkflowsSchema })
  @ApiOkResponse({ standardSchema: adminWorkflowsSchema.meta({ id: "AdminWorkflows" }) })
  async listEnvironmentWorkflows(
    @Param({ schema: environmentParams }) params: z.output<typeof environmentParams>,
  ) {
    const target = await this.projects.target(params.projectId, params.environmentId);
    const meta = await this.admin.meta(target);
    return this.admin.get(target, "workflows", adminWorkflowsSchema, {
      query: meta.features.includes("workflows.counts") ? { counts: "active" } : {},
    });
  }

  /** How its engine is doing: from revision 1, a 502 `outdated` before. */
  @Get(":projectId/environments/:environmentId/engine")
  @applyDecorators(...ids("projectId", "environmentId"), ...readsAnEnvironment)
  @SerializeOptions({ schema: adminEngineSchema })
  @ApiOkResponse({ standardSchema: adminEngineSchema.meta({ id: "AdminEngine" }) })
  async readEnvironmentEngine(
    @Param({ schema: environmentParams }) params: z.output<typeof environmentParams>,
  ) {
    const target = await this.projects.target(params.projectId, params.environmentId);
    await this.admin.require(target, "engine");
    return this.admin.get(target, "engine", adminEngineSchema);
  }

  @Get(":projectId/environments/:environmentId/runs")
  @applyDecorators(...ids("projectId", "environmentId"), ...readsAnEnvironment)
  @ApiQuery({ name: "workflow", required: false, schema: { type: "string" } })
  @ApiQuery({
    name: "status",
    required: false,
    schema: { type: "string", enum: [...RUN_STATUSES] },
  })
  @ApiQuery({ name: "after", required: false, schema: { type: "string", format: "uuid" } })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: 100 },
  })
  @SerializeOptions({ schema: adminRunsSchema })
  @ApiOkResponse({ standardSchema: adminRunsSchema.meta({ id: "AdminRuns" }) })
  async listEnvironmentRuns(
    @Param({ schema: environmentParams }) params: z.output<typeof environmentParams>,
    @Query({ schema: runsQuery }) query: z.output<typeof runsQuery>,
  ) {
    const target = await this.projects.target(params.projectId, params.environmentId);
    const filter = Object.fromEntries(
      Object.entries(query)
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => [name, String(value)]),
    );
    return this.admin.get(target, "runs", adminRunsSchema, {
      query: filter,
      relayBadRequest: true,
    });
  }

  @Get(":projectId/environments/:environmentId/runs/:runId")
  @applyDecorators(...ids("projectId", "environmentId", "runId"), ...readsAnEnvironment)
  @SerializeOptions({ schema: adminRunSchema })
  @ApiOkResponse({ standardSchema: adminRunSchema.meta({ id: "AdminRun" }) })
  async readEnvironmentRun(@Param({ schema: runParams }) params: z.output<typeof runParams>) {
    const target = await this.projects.target(params.projectId, params.environmentId);
    return this.admin.get(target, `runs/${params.runId}`, adminRunSchema, { resource: true });
  }

  @Get(":projectId/environments/:environmentId/runs/:runId/steps/:key")
  @applyDecorators(...ids("projectId", "environmentId", "runId"), ...readsAnEnvironment)
  @ApiParam({ name: "key", required: true, schema: { type: "string" } })
  @SerializeOptions({ schema: adminStepSchema })
  @ApiOkResponse({ standardSchema: adminStepSchema.meta({ id: "AdminStep" }) })
  async readEnvironmentStep(@Param({ schema: stepParams }) params: z.output<typeof stepParams>) {
    const target = await this.projects.target(params.projectId, params.environmentId);
    const path = `runs/${params.runId}/steps/${encodeURIComponent(params.key)}`;
    return this.admin.get(target, path, adminStepSchema, { resource: true });
  }
}
