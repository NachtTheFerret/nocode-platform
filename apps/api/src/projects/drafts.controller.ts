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
  Put,
  Query,
  SerializeOptions,
  UseFilters,
} from "@nestjs/common";
import {
  ApiAcceptedResponse,
  ApiFailedDependencyResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiPayloadTooLargeResponse,
} from "@nestjs/swagger";
import {
  blockingMigrationsSchema,
  branchNameSchema,
  commitDraftsSchema,
  committedSchema,
  draftRefSchema,
  draftSchema,
  draftsSchema,
  goneDraftBranchesSchema,
  jobSchema,
  mergedDraftSchema,
  repositoryErrorSchema,
  repositorySearchResultSchema,
  repositorySearchSchema,
  saveDraftSchema,
  deleteFileSchema,
  deletedFileSchema,
  moveDraftSchema,
  movedDraftsSchema,
  rebranchDraftsSchema,
  rebranchedDraftsSchema,
  saveDraftsSchema,
  savedDraftsSchema,
  startLockfileSchema,
  startMigrationsSchema,
} from "@repo/schemas";
import { z } from "zod";

import { DraftsService } from "#src/projects/drafts.service";
import { ExecutorErrorFilter } from "#src/projects/executor-client";

const projectParams = z.object({ projectId: z.uuid() });
const branchQuery = z.object({ branch: branchNameSchema });

const error = repositoryErrorSchema;

/** A route on the drafts of a project: what the executor may answer too. */
const OnTheDrafts = () =>
  applyDecorators(
    ApiParam({ name: "projectId", required: true, schema: { type: "string", format: "uuid" } }),
    ApiBadRequestResponse({
      description: "A body or a query that is invalid",
      standardSchema: error,
    }),
    ApiNotFoundResponse({
      description: "No such project, repository, branch or draft",
      standardSchema: error,
    }),
    ApiServiceUnavailableResponse({
      description: "The executor does not answer",
      standardSchema: error,
    }),
  );

/**
 * The drafts of the editor (ADR 0019): saved as they are typed, by branch and path; merged with
 * what the branch committed since; committed by the Changements dialog.
 */
@ApiTags("projects")
@UseFilters(ExecutorErrorFilter)
@Controller("projects/:projectId/repository")
export class DraftsController {
  constructor(@Inject(DraftsService) private readonly drafts: DraftsService) {}

  /** The drafts of a branch, without their text: what the explorer marks. */
  @Get("drafts")
  @OnTheDrafts()
  @SerializeOptions({ schema: draftsSchema })
  @ApiOkResponse({ standardSchema: draftsSchema.meta({ id: "Drafts" }) })
  listDrafts(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: branchQuery }) query: z.output<typeof branchQuery>,
  ) {
    return this.drafts.list(projectId, query.branch);
  }

  @Get("drafts/file")
  @OnTheDrafts()
  @SerializeOptions({ schema: draftSchema })
  @ApiOkResponse({ standardSchema: draftSchema.meta({ id: "Draft" }) })
  readDraft(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: draftRefSchema }) query: z.output<typeof draftRefSchema>,
  ) {
    return this.drafts.get(projectId, query.branch, query.path);
  }

  @Put("drafts")
  @OnTheDrafts()
  @SerializeOptions({ schema: draftSchema })
  @ApiOkResponse({ standardSchema: draftSchema })
  @ApiConflictResponse({
    description:
      "The branch is the one of a protected environment (branch_protected), or the draft the text was typed over was saved since (draft_changed)",
    standardSchema: error,
  })
  saveDraft(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: saveDraftSchema }) body: z.output<typeof saveDraftSchema>,
  ) {
    return this.drafts.save(projectId, body);
  }

  /** A new element and the files that list it, saved all or none (V3-nouvel-element). */
  @Put("drafts/batch")
  @OnTheDrafts()
  @SerializeOptions({ schema: savedDraftsSchema })
  @ApiOkResponse({ standardSchema: savedDraftsSchema.meta({ id: "SavedDrafts" }) })
  @ApiConflictResponse({
    description:
      "The branch is the one of a protected environment (branch_protected), a file a draft creates is there already (file_exists), or a draft written over another one finds it saved since (draft_changed): nothing is saved",
    standardSchema: error,
  })
  saveDrafts(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: saveDraftsSchema }) body: z.output<typeof saveDraftsSchema>,
  ) {
    return this.drafts.saveMany(projectId, body);
  }

  /**
   * Moves or renames a file as drafts (F-deplacer), all or none: the file at `to` with the text
   * of `from`, which is deleted, and the imports the move breaks named again, as the editor wrote
   * them: its own, and those of the files that import it. The same move the other way undoes it.
   */
  @Post("drafts/move")
  @HttpCode(200)
  @OnTheDrafts()
  @SerializeOptions({ schema: movedDraftsSchema })
  @ApiOkResponse({ standardSchema: movedDraftsSchema.meta({ id: "MovedDrafts" }) })
  @ApiConflictResponse({
    description:
      "The branch is the one of a protected environment (branch_protected), or the branch or a draft has a file at `to` (file_exists): nothing moves",
    standardSchema: error,
  })
  @ApiPayloadTooLargeResponse({
    description: "The file at `from` is binary and over the 2 MB a draft holds",
    standardSchema: error,
  })
  moveDraft(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: moveDraftSchema.meta({ id: "MoveDraft" }) }) body: z.output<
      typeof moveDraftSchema
    >,
  ) {
    return this.drafts.move(projectId, body);
  }

  /**
   * Deletes a file as a draft (F-deplacer), all or none: from the head of the branch, or, a file
   * only a draft adds, that draft given up; and the files that listed it, as the editor wrote them
   * again without it.
   */
  @Post("drafts/delete")
  @HttpCode(200)
  @OnTheDrafts()
  @SerializeOptions({ schema: deletedFileSchema })
  @ApiOkResponse({ standardSchema: deletedFileSchema.meta({ id: "DeletedFile" }) })
  @ApiConflictResponse({
    description: "The branch is the one of a protected environment (branch_protected)",
    standardSchema: error,
  })
  deleteRepositoryFile(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: deleteFileSchema.meta({ id: "DeleteFile" }) }) body: z.output<
      typeof deleteFileSchema
    >,
  ) {
    return this.drafts.deleteFile(projectId, body);
  }

  @Delete("drafts")
  @HttpCode(204)
  @OnTheDrafts()
  @ApiNoContentResponse({ description: "Given up: the file is as the branch has it" })
  async discardDraft(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: draftRefSchema }) query: z.output<typeof draftRefSchema>,
  ) {
    await this.drafts.discard(projectId, query.branch, query.path);
  }

  /** The branches drafts are kept on that the repository no longer has (ADR 0019). */
  @Get("drafts/gone")
  @OnTheDrafts()
  @SerializeOptions({ schema: goneDraftBranchesSchema })
  @ApiOkResponse({ standardSchema: goneDraftBranchesSchema.meta({ id: "GoneDraftBranches" }) })
  listGoneDraftBranches(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
  ) {
    return this.drafts.gone(projectId);
  }

  /** Every draft of a branch moved to another one: « Déplacer vers… » of a branch that is gone. */
  @Post("drafts/rebranch")
  @HttpCode(200)
  @OnTheDrafts()
  @SerializeOptions({ schema: rebranchedDraftsSchema })
  @ApiOkResponse({ standardSchema: rebranchedDraftsSchema.meta({ id: "RebranchedDrafts" }) })
  @ApiConflictResponse({
    description:
      "The branch is the one of a protected environment (branch_protected), or has a draft of one of the files already (file_exists)",
    standardSchema: error,
  })
  rebranchDrafts(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: rebranchDraftsSchema.meta({ id: "RebranchDrafts" }) }) body: z.output<
      typeof rebranchDraftsSchema
    >,
  ) {
    return this.drafts.rebranch(projectId, body.from, body.to);
  }

  /** Every draft of a branch given up: « Abandonner » of a branch that is gone. */
  @Delete("drafts/branch")
  @HttpCode(204)
  @OnTheDrafts()
  @ApiNoContentResponse({ description: "Given up: the branch has no draft any more" })
  async discardBranchDrafts(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: branchQuery }) query: z.output<typeof branchQuery>,
  ) {
    await this.drafts.discardBranch(projectId, query.branch);
  }

  @Post("drafts/merge")
  @HttpCode(200)
  @OnTheDrafts()
  @SerializeOptions({ schema: mergedDraftSchema })
  @ApiOkResponse({ standardSchema: mergedDraftSchema.meta({ id: "MergedDraft" }) })
  @ApiConflictResponse({ description: "The draft changed during the merge", standardSchema: error })
  mergeDraft(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: draftRefSchema }) body: z.output<typeof draftRefSchema>,
  ) {
    return this.drafts.merge(projectId, body.branch, body.path);
  }

  /**
   * Searches the text files of a branch, each of its drafts in place of its file (Ctrl Maj F in
   * the editor): the lines that match, by file.
   */
  @Post("search")
  @HttpCode(200)
  @OnTheDrafts()
  @SerializeOptions({ schema: repositorySearchResultSchema })
  @ApiOkResponse({
    standardSchema: repositorySearchResultSchema.meta({ id: "RepositorySearchResult" }),
  })
  searchRepository(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: repositorySearchSchema.meta({ id: "RepositorySearch" }) })
    body: z.output<typeof repositorySearchSchema>,
  ) {
    return this.drafts.search(projectId, body);
  }

  /** Commits drafts of a branch with the author the tool's settings give, and pushes them. */
  @Post("commits")
  @OnTheDrafts()
  @SerializeOptions({ schema: committedSchema })
  @ApiCreatedResponse({ standardSchema: committedSchema.meta({ id: "Committed" }) })
  @ApiConflictResponse({
    description: "A draft is behind its branch or holds conflicts, or the branch or remote moved",
    standardSchema: error,
  })
  @ApiFailedDependencyResponse({
    description: "The remote refused the push",
    standardSchema: error,
  })
  commitDrafts(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: commitDraftsSchema }) body: z.output<typeof commitDraftsSchema>,
  ) {
    return this.drafts.commit(projectId, body);
  }

  /**
   * Writes the migration of a branch again, with the answers to what drizzle-kit asked of the one
   * before (rename or new): 202, and the job to follow. The checks and Dev follow it, as after a
   * commit that changed the tables.
   */
  @Post("migrations")
  @HttpCode(202)
  @OnTheDrafts()
  @SerializeOptions({ schema: jobSchema })
  @ApiAcceptedResponse({ standardSchema: jobSchema })
  @ApiConflictResponse({
    description:
      "The branch is protected; the history cannot be read (migrations_unreadable), or the migrations to remove are not those that block Dev (migrations_changed), or another environment may have applied one (migrations_elsewhere): nothing is committed",
    standardSchema: error,
  })
  startMigrations(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: startMigrationsSchema }) body: z.output<typeof startMigrationsSchema>,
  ) {
    return this.drafts.migrate(projectId, body);
  }

  /**
   * The migration that does not apply in Dev, as its last deploy of the branch said, and those to
   * remove for the next ones to go: asked with `remove`, none else.
   */
  @Get("migrations/blocking")
  @OnTheDrafts()
  @SerializeOptions({ schema: blockingMigrationsSchema })
  @ApiOkResponse({
    standardSchema: blockingMigrationsSchema.meta({ id: "BlockingMigrations" }),
  })
  readBlockingMigrations(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: branchQuery }) query: z.output<typeof branchQuery>,
  ) {
    return this.drafts.blockingMigrations(projectId, query.branch);
  }

  /**
   * Writes `pnpm-lock.yaml` of a branch again, which the tool does after a commit that changes a
   * manifest, when that failed: 202, and the job to follow. The checks and Dev follow it.
   */
  @Post("lockfile")
  @HttpCode(202)
  @OnTheDrafts()
  @SerializeOptions({ schema: jobSchema })
  @ApiAcceptedResponse({ standardSchema: jobSchema })
  @ApiConflictResponse({ description: "The branch is protected", standardSchema: error })
  startLockfile(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: startLockfileSchema }) body: z.output<typeof startLockfileSchema>,
  ) {
    return this.drafts.lock(projectId, body);
  }
}
