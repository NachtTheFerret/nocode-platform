import {
  applyDecorators,
  Body,
  Controller,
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
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import {
  jobSchema,
  jobsQuerySchema,
  jobsSchema,
  repositoryErrorSchema,
  startChecksSchema,
} from "@repo/schemas";
import { z } from "zod";

import { DraftsService } from "#src/projects/drafts.service";
import { ExecutorClient, ExecutorErrorFilter } from "#src/projects/executor-client";
import { RepositoryService } from "#src/projects/repository.service";

const projectParams = z.object({ projectId: z.uuid() });
const jobParams = projectParams.extend({ jobId: z.uuid() });

const error = repositoryErrorSchema;

const OnTheJobs = () =>
  applyDecorators(
    ApiParam({ name: "projectId", required: true, schema: { type: "string", format: "uuid" } }),
    ApiBadRequestResponse({
      description: "A body or a query that is invalid",
      standardSchema: error,
    }),
    ApiNotFoundResponse({
      description: "No such project, repository, branch or job",
      standardSchema: error,
    }),
    ApiServiceUnavailableResponse({
      description: "The executor does not answer",
      standardSchema: error,
    }),
  );

/**
 * The jobs of the executor on the branches of a project: their checks, the CI of the tool (ADR
 * 0019), which every commit starts. The executor keeps the latest ones until it restarts.
 */
@ApiTags("projects")
@UseFilters(ExecutorErrorFilter)
@Controller("projects/:projectId/repository")
export class JobsController {
  constructor(
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(DraftsService) private readonly drafts: DraftsService,
  ) {}

  @Post("checks")
  @HttpCode(202)
  @OnTheJobs()
  @SerializeOptions({ schema: jobSchema })
  @ApiAcceptedResponse({ standardSchema: jobSchema.meta({ id: "Job" }) })
  async startChecks(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: startChecksSchema }) body: z.output<typeof startChecksSchema>,
  ) {
    return this.drafts.startChecks(projectId, body);
  }

  @Get("jobs")
  @OnTheJobs()
  @SerializeOptions({ schema: jobsSchema })
  @ApiOkResponse({ standardSchema: jobsSchema.meta({ id: "Jobs" }) })
  async listJobs(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: jobsQuerySchema }) query: z.output<typeof jobsQuerySchema>,
  ) {
    await this.repositories.existing(projectId);
    return this.executor.jobs(projectId, query.branch, query.kind);
  }

  @Get("jobs/:jobId")
  @ApiParam({ name: "jobId", required: true, schema: { type: "string", format: "uuid" } })
  @OnTheJobs()
  @SerializeOptions({ schema: jobSchema })
  @ApiOkResponse({ standardSchema: jobSchema })
  async readJob(@Param({ schema: jobParams }) { projectId, jobId }: z.output<typeof jobParams>) {
    await this.repositories.existing(projectId);
    return this.executor.job(projectId, jobId);
  }
}
