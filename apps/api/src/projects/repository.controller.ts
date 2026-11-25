import {
  applyDecorators,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  SerializeOptions,
  UseFilters,
} from "@nestjs/common";
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import {
  createdBranchSchema,
  elementIndexQuerySchema,
  elementIndexSchema,
  createRepositorySchema,
  formatFileSchema,
  formattedFileSchema,
  newBranchSchema,
  remoteSchema,
  replaceTokenSchema,
  repositoryErrorSchema,
  repositoryFileSchema,
  repositoryPathQuerySchema,
  repositorySchema,
  repositoryTreeSchema,
} from "@repo/schemas";
import { z } from "zod";

import { DevService } from "#src/projects/dev.service";
import { ExecutorErrorFilter } from "#src/projects/executor-client";
import { RepositoryService } from "#src/projects/repository.service";

const projectParams = z.object({ projectId: z.uuid() });

const error = repositoryErrorSchema.meta({ id: "RepositoryError" });

/** A route on the repository of a project: what the executor or the remote may answer. */
const OnTheRepository = () =>
  applyDecorators(
    ApiParam({ name: "projectId", required: true, schema: { type: "string", format: "uuid" } }),
    ApiBadRequestResponse({
      description: "A body or a query that is invalid",
      standardSchema: error,
    }),
    ApiNotFoundResponse({
      description: "No such project, or it has no repository yet, or no such branch or file",
      standardSchema: error,
    }),
    ApiBadGatewayResponse({
      description: "The remote repository refused the token, or could not be reached",
      standardSchema: error,
    }),
    ApiServiceUnavailableResponse({
      description: "The executor does not answer, or refuses the platform",
      standardSchema: error,
    }),
  );

/**
 * The git repository of a project, held by the executor (ADR 0020): created from scratch or from
 * a remote, linked to a remote later, fetched; its branches, folders and files.
 */
@ApiTags("projects")
@UseFilters(ExecutorErrorFilter)
@Controller("projects/:projectId/repository")
export class RepositoryController {
  constructor(
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(DevService) private readonly dev: DevService,
  ) {}

  /** Its address and token hint, and its branches as the executor holds them (null if down). */
  @Get()
  @OnTheRepository()
  @SerializeOptions({ schema: repositorySchema })
  @ApiOkResponse({ standardSchema: repositorySchema.meta({ id: "Repository" }) })
  getRepository(@Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>) {
    return this.repositories.get(projectId);
  }

  @Put()
  @HttpCode(201)
  @OnTheRepository()
  @SerializeOptions({ schema: repositorySchema })
  @ApiCreatedResponse({ standardSchema: repositorySchema })
  @ApiConflictResponse({
    description: "The project has a repository already, or the remote given is not empty",
    standardSchema: error,
  })
  createRepository(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: createRepositorySchema }) body: z.output<typeof createRepositorySchema>,
  ) {
    return this.repositories.create(projectId, body);
  }

  @Put("remote")
  @OnTheRepository()
  @SerializeOptions({ schema: repositorySchema })
  @ApiOkResponse({ standardSchema: repositorySchema })
  @ApiConflictResponse({
    description: "The project has a remote already, or the remote given is not empty",
    standardSchema: error,
  })
  linkRemote(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: remoteSchema }) body: z.output<typeof remoteSchema>,
  ) {
    return this.repositories.linkRemote(projectId, body);
  }

  /** A new token, kept once a fetch with it went through. */
  @Put("token")
  @OnTheRepository()
  @SerializeOptions({ schema: repositorySchema })
  @ApiOkResponse({ standardSchema: repositorySchema })
  @ApiConflictResponse({ description: "The project has no remote", standardSchema: error })
  async replaceRepositoryToken(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: replaceTokenSchema }) body: z.output<typeof replaceTokenSchema>,
  ) {
    const repository = await this.repositories.replaceToken(projectId, body.token);
    // The new token fetched the remote, as a fetch does: Dev deploys again when it moved its branch.
    const { workspace } = repository;
    if (workspace) {
      this.dev.inBackground(projectId, () => this.dev.afterFetch(projectId, workspace));
    }
    return repository;
  }

  @Post("fetch")
  @HttpCode(200)
  @OnTheRepository()
  @SerializeOptions({ schema: repositorySchema })
  @ApiOkResponse({ standardSchema: repositorySchema })
  @ApiConflictResponse({ description: "The project has no remote", standardSchema: error })
  async fetchRepository(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
  ) {
    const repository = await this.repositories.fetch(projectId);
    // Dev deploys again when the fetch moved its branch.
    const { workspace } = repository;
    if (workspace) {
      this.dev.inBackground(projectId, () => this.dev.afterFetch(projectId, workspace));
    }
    return repository;
  }

  @Post("branches")
  @OnTheRepository()
  @SerializeOptions({ schema: createdBranchSchema })
  @ApiCreatedResponse({ standardSchema: createdBranchSchema.meta({ id: "CreatedBranch" }) })
  @ApiConflictResponse({
    description: "The branch exists, or the remote has it already",
    standardSchema: error,
  })
  createRepositoryBranch(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: newBranchSchema }) body: z.output<typeof newBranchSchema>,
  ) {
    return this.repositories.createBranch(projectId, body);
  }

  @Get("tree")
  @OnTheRepository()
  @SerializeOptions({ schema: repositoryTreeSchema })
  @ApiOkResponse({ standardSchema: repositoryTreeSchema.meta({ id: "RepositoryTree" }) })
  readRepositoryTree(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: repositoryPathQuerySchema })
    query: z.output<typeof repositoryPathQuerySchema>,
  ) {
    return this.repositories.tree(projectId, query.branch, query.path);
  }

  @Get("index")
  @OnTheRepository()
  @SerializeOptions({ schema: elementIndexSchema })
  @ApiOkResponse({ standardSchema: elementIndexSchema.meta({ id: "ElementIndex" }) })
  readElementIndex(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: elementIndexQuerySchema }) query: z.output<typeof elementIndexQuerySchema>,
  ) {
    return this.repositories.index(projectId, query.branch);
  }

  @Get("file")
  @OnTheRepository()
  @SerializeOptions({ schema: repositoryFileSchema })
  @ApiOkResponse({ standardSchema: repositoryFileSchema.meta({ id: "RepositoryFile" }) })
  readRepositoryFile(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: repositoryPathQuerySchema })
    query: z.output<typeof repositoryPathQuerySchema>,
  ) {
    return this.repositories.file(projectId, query.branch, query.path);
  }

  /** A file of the editor as its project's formatter leaves it, after a visual edit (ADR 0019). */
  @Post("format")
  @HttpCode(200)
  @OnTheRepository()
  @SerializeOptions({ schema: formattedFileSchema })
  @ApiOkResponse({ standardSchema: formattedFileSchema.meta({ id: "FormattedFile" }) })
  formatRepositoryFile(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: formatFileSchema }) body: z.output<typeof formatFileSchema>,
  ) {
    return this.repositories.format(projectId, body);
  }
}
