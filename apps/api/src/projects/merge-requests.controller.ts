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
  ApiFailedDependencyResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiQuery,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import {
  branchComparisonSchema,
  mergeConflictSchema,
  mergeConflictsSchema,
  mergeMergeRequestSchema,
  mergeRequestParamsSchema,
  mergeRequestSchema,
  mergeRequestsSchema,
  migrationCheckSchema,
  newMergeRequestSchema,
  repositoryErrorSchema,
  repositoryPathSchema,
  resolveConflictsSchema,
  resolvedConflictsSchema,
} from "@repo/schemas";
import { z } from "zod";

import { ConflictsService } from "#src/projects/conflicts.service";
import { ExecutorErrorFilter } from "#src/projects/executor-client";
import { MergeRequestsService } from "#src/projects/merge-requests.service";

const repositoryPathQuery = z.object({ path: repositoryPathSchema });

const projectParams = z.object({ projectId: z.uuid() });

const error = repositoryErrorSchema.meta({ id: "RepositoryError" });

const request = mergeRequestSchema.meta({ id: "MergeRequest" });

/** A route on the merge requests of a project: what the executor or the remote may answer. */
const OnTheRequests = (withNumber = false) =>
  applyDecorators(
    ApiParam({ name: "projectId", required: true, schema: { type: "string", format: "uuid" } }),
    ...(withNumber
      ? [ApiParam({ name: "number", required: true, schema: { type: "integer", minimum: 1 } })]
      : []),
    ApiBadRequestResponse({
      description: "A body or a number that is invalid",
      standardSchema: error,
    }),
    ApiNotFoundResponse({
      description: "No such project, or it has no repository yet, or no such request or branch",
      standardSchema: error,
    }),
    ApiServiceUnavailableResponse({
      description: "The executor does not answer, or refuses the platform",
      standardSchema: error,
    }),
    ApiConflictResponse({
      description:
        "The request is closed or comes from a fork, or the host refuses what it is asked",
      standardSchema: error,
    }),
    ApiFailedDependencyResponse({
      description: "The host of the remote refused the token or the call, or could not be asked",
      standardSchema: error,
    }),
  );

/**
 * The merge requests of a project (ADR 0029): kept by the tool for a project without a remote, or
 * whose remote is a git server with none; GitHub's pull requests for a repository there. A request
 * brings a branch into another; a promotion is one, from the branch of an environment to that of
 * the next.
 */
@ApiTags("projects")
@UseFilters(ExecutorErrorFilter)
@Controller("projects/:projectId/merge-requests")
export class MergeRequestsController {
  constructor(
    @Inject(MergeRequestsService) private readonly requests: MergeRequestsService,
    @Inject(ConflictsService) private readonly conflicts: ConflictsService,
  ) {}

  /** The open ones first, then the merged and the closed, each the newest first. */
  @Get()
  @OnTheRequests()
  @SerializeOptions({ schema: mergeRequestsSchema })
  @ApiOkResponse({ standardSchema: mergeRequestsSchema.meta({ id: "MergeRequests" }) })
  listMergeRequests(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
  ) {
    return this.requests.list(projectId);
  }

  @Post()
  @HttpCode(201)
  @OnTheRequests()
  @SerializeOptions({ schema: mergeRequestSchema })
  @ApiCreatedResponse({ standardSchema: request })
  @ApiConflictResponse({
    description:
      "A request already merges these two branches, or the host has no target or refuses it",
    standardSchema: error,
  })
  @ApiFailedDependencyResponse({
    description: "The host of the remote could not be asked what it is",
    standardSchema: error,
  })
  createMergeRequest(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: newMergeRequestSchema }) body: z.output<typeof newMergeRequestSchema>,
  ) {
    return this.requests.create(projectId, body);
  }

  @Get(":number")
  @OnTheRequests(true)
  @SerializeOptions({ schema: mergeRequestSchema })
  @ApiOkResponse({ standardSchema: request })
  getMergeRequest(
    @Param({ schema: mergeRequestParamsSchema })
    { projectId, number }: z.output<typeof mergeRequestParamsSchema>,
  ) {
    return this.requests.get(projectId, number);
  }

  /** What merging it would do and bring now: its commits, files and migrations. */
  @Get(":number/comparison")
  @OnTheRequests(true)
  @SerializeOptions({ schema: branchComparisonSchema })
  @ApiOkResponse({ standardSchema: branchComparisonSchema.meta({ id: "BranchComparison" }) })
  compareMergeRequest(
    @Param({ schema: mergeRequestParamsSchema })
    { projectId, number }: z.output<typeof mergeRequestParamsSchema>,
  ) {
    return this.requests.compare(projectId, number);
  }

  /**
   * Whether its migrations apply once merged, replayed on an empty database of the Postgres of Dev:
   * a warning, which refuses no merge. 503 `dev_unavailable` without one.
   */
  @Get(":number/migration-check")
  @OnTheRequests(true)
  @SerializeOptions({ schema: migrationCheckSchema })
  @ApiOkResponse({ standardSchema: migrationCheckSchema.meta({ id: "MigrationCheck" }) })
  @ApiConflictResponse({
    description:
      "The request is not open or comes from a fork, its branches have no commit in common, or the host refuses",
    standardSchema: error,
  })
  checkMergeRequestMigrations(
    @Param({ schema: mergeRequestParamsSchema })
    { projectId, number }: z.output<typeof mergeRequestParamsSchema>,
  ) {
    return this.requests.checkMigrations(projectId, number);
  }

  /** The files its branches both changed, which git does not merge: none when they merge. */
  @Get(":number/conflicts")
  @OnTheRequests(true)
  @SerializeOptions({ schema: mergeConflictsSchema })
  @ApiOkResponse({ standardSchema: mergeConflictsSchema.meta({ id: "MergeConflicts" }) })
  @ApiConflictResponse({
    description:
      "The request is not open or comes from a fork, its branches have no commit in common, or the host refuses",
    standardSchema: error,
  })
  listMergeConflicts(
    @Param({ schema: mergeRequestParamsSchema })
    { projectId, number }: z.output<typeof mergeRequestParamsSchema>,
  ) {
    return this.conflicts.list(projectId, number);
  }

  /** One of them: its text in both branches, and the two put together with git's marks. */
  @Get(":number/conflicts/file")
  @OnTheRequests(true)
  @ApiQuery({ name: "path", required: true, schema: { type: "string" } })
  @SerializeOptions({ schema: mergeConflictSchema })
  @ApiOkResponse({ standardSchema: mergeConflictSchema.meta({ id: "MergeConflict" }) })
  @ApiConflictResponse({
    description: "The request is not open or comes from a fork, or the host refuses",
    standardSchema: error,
  })
  getMergeConflict(
    @Param({ schema: mergeRequestParamsSchema })
    { projectId, number }: z.output<typeof mergeRequestParamsSchema>,
    @Query({ schema: repositoryPathQuery }) { path }: z.output<typeof repositoryPathQuery>,
  ) {
    return this.conflicts.get(projectId, number, path);
  }

  /**
   * Settles them all by a merge commit of the target on the source, pushed when there is a remote:
   * the request is then a fast-forward. Its checks and Dev run as after a commit.
   */
  @Post(":number/conflicts")
  @HttpCode(201)
  @OnTheRequests(true)
  @SerializeOptions({ schema: resolvedConflictsSchema })
  @ApiCreatedResponse({ standardSchema: resolvedConflictsSchema.meta({ id: "ResolvedConflicts" }) })
  @ApiConflictResponse({
    description:
      "The request is not open, a branch moved, a file is left in conflict (`paths`), nothing is in conflict, or the source is the branch of a protected environment",
    standardSchema: error,
  })
  @ApiFailedDependencyResponse({
    description: "The remote refused the push or the token, or could not be reached",
    standardSchema: error,
  })
  resolveMergeConflicts(
    @Param({ schema: mergeRequestParamsSchema })
    { projectId, number }: z.output<typeof mergeRequestParamsSchema>,
    @Body({ schema: resolveConflictsSchema }) body: z.output<typeof resolveConflictsSchema>,
  ) {
    return this.conflicts.resolve(projectId, number, body);
  }

  /** A fast-forward, else a merge commit; then the target pushed when there is a remote. */
  @Post(":number/merge")
  @HttpCode(200)
  @OnTheRequests(true)
  @SerializeOptions({ schema: mergeRequestSchema })
  @ApiOkResponse({ standardSchema: request })
  @ApiConflictResponse({
    description:
      "The request is not open, a branch moved, the merge conflicts or brings nothing, the migration of its tables is missing, or the host refuses it",
    standardSchema: error,
  })
  @ApiFailedDependencyResponse({
    description: "The remote refused the push or the token, or could not be reached",
    standardSchema: error,
  })
  mergeMergeRequest(
    @Param({ schema: mergeRequestParamsSchema })
    { projectId, number }: z.output<typeof mergeRequestParamsSchema>,
    @Body({ schema: mergeMergeRequestSchema }) body: z.output<typeof mergeMergeRequestSchema>,
  ) {
    return this.requests.merge(projectId, number, body);
  }

  @Post(":number/close")
  @HttpCode(200)
  @OnTheRequests(true)
  @SerializeOptions({ schema: mergeRequestSchema })
  @ApiOkResponse({ standardSchema: request })
  @ApiConflictResponse({ description: "The request is merged or closed", standardSchema: error })
  closeMergeRequest(
    @Param({ schema: mergeRequestParamsSchema })
    { projectId, number }: z.output<typeof mergeRequestParamsSchema>,
  ) {
    return this.requests.close(projectId, number);
  }
}
