import {
  applyDecorators,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
  SerializeOptions,
  StreamableFile,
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
  ApiPayloadTooLargeResponse,
  ApiProduces,
  ApiResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import {
  branchDeletionSchema,
  commitConventionSchema,
  createdBranchSchema,
  createRepositorySchema,
  deleteBranchSchema,
  deletedBranchSchema,
  elementIndexQuerySchema,
  elementIndexSchema,
  formatFileSchema,
  formattedFileSchema,
  mergeConflictSchema,
  newBranchSchema,
  remoteSchema,
  replaceTokenSchema,
  repositoryArchiveQuerySchema,
  repositoryErrorSchema,
  repositoryFileQuerySchema,
  repositoryFileSchema,
  repositoryFilesSchema,
  repositoryHostChoiceSchema,
  repositoryPathQuerySchema,
  repositoryRawQuerySchema,
  repositorySchema,
  repositoryTreeSchema,
  toolCodeConflictQuerySchema,
  toolCodeSchema,
  updatedToolCodeSchema,
  updateToolCodeSchema,
  versionHistoryQuerySchema,
  versionHistorySchema,
  versionSourceQuerySchema,
  versionSourceSchema,
} from "@repo/schemas";
import { z } from "zod";

import { BranchesService } from "#src/projects/branches.service";
import { DevService } from "#src/projects/dev.service";
import { ExecutorErrorFilter } from "#src/projects/executor-client";
import { RepositoryService } from "#src/projects/repository.service";
import { ToolCodeService } from "#src/projects/tool-code.service";

const projectParams = z.object({ projectId: z.uuid() });

const error = repositoryErrorSchema.meta({ id: "RepositoryError" });

/**
 * The type an image of a branch is served as, by its extension, to show it: none that can run a
 * script, as SVG can. Any other file is served as bytes to save.
 */
const IMAGE_TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["bmp", "image/bmp"],
  ["ico", "image/x-icon"],
]);

/** What the route of the bytes sets on its answer: no more of Express than that. */
interface RawAnswer {
  setHeader(name: string, value: string): unknown;
  status(code: number): unknown;
}

/** `Content-Disposition` with a file's name: plain ASCII for old readers, UTF-8 for the others. */
function disposition(kind: "inline" | "attachment", name: string) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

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
    ApiFailedDependencyResponse({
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
    @Inject(BranchesService) private readonly branches: BranchesService,
    @Inject(ToolCodeService) private readonly toolCode: ToolCodeService,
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
  async createRepository(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: createRepositorySchema }) body: z.output<typeof createRepositorySchema>,
  ) {
    const repository = await this.repositories.create(projectId, body);
    await this.dev.afterRepository(projectId);
    return repository;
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

  /**
   * What serves its remote (ADR 0029), chosen by hand, or recognized again (`auto`) from its
   * address or by asking its API with the token.
   */
  @Put("host")
  @OnTheRepository()
  @SerializeOptions({ schema: repositorySchema })
  @ApiOkResponse({ standardSchema: repositorySchema })
  @ApiConflictResponse({ description: "The project has no remote", standardSchema: error })
  setRepositoryHost(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: repositoryHostChoiceSchema }) body: z.output<typeof repositoryHostChoiceSchema>,
  ) {
    return this.repositories.setHost(projectId, body);
  }

  /** The convention the titles of its commits follow (ADR 0020), held at each commit. */
  @Put("commit-convention")
  @OnTheRepository()
  @SerializeOptions({ schema: repositorySchema })
  @ApiOkResponse({ standardSchema: repositorySchema })
  @ApiNotFoundResponse({ description: "The project has no repository yet", standardSchema: error })
  setCommitConvention(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: commitConventionSchema }) body: z.output<typeof commitConventionSchema>,
  ) {
    return this.repositories.setCommitConvention(projectId, body);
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
    description:
      "The branch exists, or the remote has it already; or it is the one of a protected environment, and the migration of the tables of `from` is missing",
    standardSchema: error,
  })
  createRepositoryBranch(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: newBranchSchema }) body: z.output<typeof newBranchSchema>,
  ) {
    return this.branches.create(projectId, body);
  }

  /** What deleting a branch would lose: its own commits, its drafts, the requests it is in. */
  @Get("branches/deletion")
  @OnTheRepository()
  @SerializeOptions({ schema: branchDeletionSchema })
  @ApiOkResponse({ standardSchema: branchDeletionSchema.meta({ id: "BranchDeletion" }) })
  @ApiConflictResponse({
    description: "The host of the remote refuses the token its merge requests",
    standardSchema: error,
  })
  previewBranchDeletion(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: elementIndexQuerySchema }) query: z.output<typeof elementIndexQuerySchema>,
  ) {
    return this.branches.deletion(projectId, query.branch);
  }

  /** Deletes a branch, on the remote too: never an environment's, nor the default one. */
  @Post("branches/delete")
  @HttpCode(200)
  @OnTheRepository()
  @SerializeOptions({ schema: deletedBranchSchema })
  @ApiOkResponse({ standardSchema: deletedBranchSchema.meta({ id: "DeletedBranch" }) })
  @ApiConflictResponse({
    description:
      "The branch is the default one, an environment's, in an open request, moved, or has commits of its own",
    standardSchema: error,
  })
  deleteRepositoryBranch(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: deleteBranchSchema }) body: z.output<typeof deleteBranchSchema>,
  ) {
    return this.branches.delete(projectId, body);
  }

  /**
   * The code the tool wrote on a branch, against what it writes today (ADR 0030): what an update
   * would change, and the files both changed. Nothing is changed.
   */
  @Get("tool-code")
  @OnTheRepository()
  @SerializeOptions({ schema: toolCodeSchema })
  @ApiOkResponse({ standardSchema: toolCodeSchema.meta({ id: "ToolCode" }) })
  readToolCode(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: elementIndexQuerySchema }) query: z.output<typeof elementIndexQuerySchema>,
  ) {
    return this.toolCode.read(projectId, query.branch);
  }

  /** One of the files both changed: `source` is the project's, `target` the tool's. */
  @Get("tool-code/conflict")
  @OnTheRepository()
  @SerializeOptions({ schema: mergeConflictSchema })
  @ApiOkResponse({ standardSchema: mergeConflictSchema.meta({ id: "MergeConflict" }) })
  readToolCodeConflict(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: toolCodeConflictQuerySchema })
    query: z.output<typeof toolCodeConflictQuerySchema>,
  ) {
    return this.toolCode.conflict(projectId, query);
  }

  /**
   * Makes a branch that has the code of the tool up to date, every conflict settled, and opens its
   * merge request: `request` null and a `refusal` when the host of the remote does not open it.
   */
  @Post("tool-code")
  @HttpCode(201)
  @OnTheRepository()
  @SerializeOptions({ schema: updatedToolCodeSchema })
  @ApiCreatedResponse({ standardSchema: updatedToolCodeSchema.meta({ id: "UpdatedToolCode" }) })
  @ApiConflictResponse({
    description:
      "The branch moved, a file is left in conflict (`paths`), or there is nothing to update",
    standardSchema: error,
  })
  @ApiFailedDependencyResponse({
    description: "The remote refused the push or the token, or could not be reached",
    standardSchema: error,
  })
  updateToolCode(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: updateToolCodeSchema }) body: z.output<typeof updateToolCodeSchema>,
  ) {
    return this.toolCode.update(projectId, body);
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

  /** The paths of every file of a branch, never under node_modules: what Ctrl K finds. */
  @Get("files")
  @OnTheRepository()
  @SerializeOptions({ schema: repositoryFilesSchema })
  @ApiOkResponse({ standardSchema: repositoryFilesSchema.meta({ id: "RepositoryFiles" }) })
  readRepositoryFiles(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: elementIndexQuerySchema }) query: z.output<typeof elementIndexQuerySchema>,
  ) {
    return this.repositories.fileList(projectId, query.branch);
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

  /**
   * When each version of a workflow started on the branch, its commit and why (ADR 0022). 404
   * when the branch has no such workflow.
   */
  @Get("version-history")
  @OnTheRepository()
  @SerializeOptions({ schema: versionHistorySchema })
  @ApiOkResponse({ standardSchema: versionHistorySchema.meta({ id: "VersionHistory" }) })
  readVersionHistory(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: versionHistoryQuerySchema }) query: z.output<typeof versionHistoryQuerySchema>,
  ) {
    return this.repositories.versionHistory(projectId, query.branch, query.slug);
  }

  /**
   * Where the code of a version of a workflow is (ADR 0022): in the branch, or in the newest
   * commit that has it, for the console to restore it for the runs it blocks. 404 when no commit
   * of the branch's history has it.
   */
  @Get("version-source")
  @OnTheRepository()
  @SerializeOptions({ schema: versionSourceSchema })
  @ApiOkResponse({ standardSchema: versionSourceSchema.meta({ id: "VersionSource" }) })
  readVersionSource(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: versionSourceQuerySchema }) query: z.output<typeof versionSourceQuerySchema>,
  ) {
    return this.repositories.versionSource(projectId, query.branch, query.slug, query.version);
  }

  @Get("file")
  @OnTheRepository()
  @SerializeOptions({ schema: repositoryFileSchema })
  @ApiOkResponse({ standardSchema: repositoryFileSchema.meta({ id: "RepositoryFile" }) })
  readRepositoryFile(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: repositoryFileQuerySchema })
    query: z.output<typeof repositoryFileQuerySchema>,
  ) {
    return this.repositories.file(projectId, query.branch, query.path, query.commit);
  }

  /**
   * The bytes of a file of a branch, whatever they hold (V3-fichier-ordinaire): an image the
   * console shows, a file it downloads. Its blob is its ETag: an image shown again is not sent
   * again. Bytes of a user's repository are never run by the page: no type is guessed from them
   * (nosniff), an image is one of `IMAGE_TYPES`, anything else is a file to save, and the
   * sandbox of its CSP holds a page opened at its address.
   */
  @Get("raw")
  @OnTheRepository()
  @ApiProduces("application/octet-stream", ...new Set(IMAGE_TYPES.values()))
  @ApiOkResponse({
    description: "The bytes of the file",
    schema: { type: "string", format: "binary" },
  })
  @ApiResponse({ status: 304, description: "The browser has these bytes already (its ETag)" })
  @ApiPayloadTooLargeResponse({ description: "A file over 20 MB", standardSchema: error })
  async readRepositoryRaw(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: repositoryRawQuerySchema })
    query: z.output<typeof repositoryRawQuerySchema>,
    @Headers("if-none-match") seen: string | undefined,
    @Res({ passthrough: true }) answer: RawAnswer,
  ) {
    const raw = await this.repositories.raw(projectId, query.branch, query.path);
    const etag = `"${raw.sha}"`;
    answer.setHeader("ETag", etag);
    answer.setHeader("Cache-Control", "private, no-cache");
    answer.setHeader("X-Content-Type-Options", "nosniff");
    answer.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    if (seen?.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) {
      answer.status(304);
      return undefined;
    }
    const name = raw.path.slice(raw.path.lastIndexOf("/") + 1);
    const type = IMAGE_TYPES.get(name.slice(name.lastIndexOf(".") + 1).toLowerCase());
    return new StreamableFile(raw.bytes, {
      type: type ?? "application/octet-stream",
      disposition: disposition(
        type && query.download === undefined ? "inline" : "attachment",
        name,
      ),
      length: raw.bytes.length,
    });
  }

  /**
   * The committed files of a branch as a zip (« Télécharger le code »): the code of a project with
   * no remote, which no clone can get. Its drafts are not in it: they are not committed yet.
   */
  @Get("archive")
  @OnTheRepository()
  @ApiProduces("application/zip")
  @ApiOkResponse({
    description:
      "The zip of the branch, its files in a folder named for the project and the branch",
    schema: { type: "string", format: "binary" },
  })
  @ApiPayloadTooLargeResponse({ description: "An archive over 50 MB", standardSchema: error })
  async readRepositoryArchive(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: repositoryArchiveQuerySchema })
    query: z.output<typeof repositoryArchiveQuerySchema>,
    @Res({ passthrough: true }) answer: RawAnswer,
  ) {
    const archive = await this.repositories.archive(projectId, query.branch);
    // Its head moves with each commit: nothing keeps an older one.
    answer.setHeader("Cache-Control", "private, no-store");
    answer.setHeader("X-Content-Type-Options", "nosniff");
    return new StreamableFile(archive.bytes, {
      type: "application/zip",
      disposition: disposition("attachment", `${archive.name}.zip`),
      length: archive.bytes.length,
    });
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
