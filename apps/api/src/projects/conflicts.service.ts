import { Inject, Injectable, Logger } from "@nestjs/common";
import { hasConflictMarks, type resolveConflictsSchema } from "@repo/schemas";
import type { z } from "zod";

import { bestEffort } from "#src/projects/background";
import { BranchCommits } from "#src/projects/branch-commits.service";
import { ExecutorClient, ExecutorError } from "#src/projects/executor-client";
import { MergeRequestsService } from "#src/projects/merge-requests.service";
import { RepositoryService } from "#src/projects/repository.service";

/** The pushes the server turned down or the branch it moved on: the tool takes its branches. */
const REMOTE_REFUSALS = new Set(["remote_moved", "remote_refused"]);

/**
 * The conflicts of an open merge request (ADR 0029, K27), settled in the tool: a merge commit of
 * the target on the source, which is a commit of the tool like any other. The target moves by the
 * merge of the request alone.
 */
@Injectable()
export class ConflictsService {
  private readonly logger = new Logger(ConflictsService.name);

  constructor(
    @Inject(MergeRequestsService) private readonly requests: MergeRequestsService,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
  ) {}

  async list(projectId: string, number: number) {
    const { source, target } = await this.requests.openBranches(projectId, number);
    return this.executor.conflicts(projectId, source, target);
  }

  async get(projectId: string, number: number, path: string) {
    const { source, target } = await this.requests.openBranches(projectId, number);
    return this.executor.conflict(projectId, source, target, path);
  }

  /**
   * Settles them all at once, on the heads the page showed. Not on the branch of a protected
   * environment, which takes its changes by a request only; nor with a text git's marks are left in.
   */
  async resolve(projectId: string, number: number, body: z.output<typeof resolveConflictsSchema>) {
    const { source, target } = await this.requests.openBranches(projectId, number);
    await this.branchCommits.refuseProtected(projectId, source);
    const marked = body.files.filter(
      (file) => "content" in file && hasConflictMarks(file.content, source, target),
    );
    if (marked.length > 0) {
      throw new ExecutorError(
        409,
        "merge_conflict",
        "Conflict marks are left",
        marked.map((file) => file.path),
      );
    }
    let resolved;
    try {
      resolved = await this.repositories.resolveConflicts(projectId, {
        source,
        target,
        expected: body.expected,
        // As git names a merge: conventions of commit titles leave such a title alone.
        message: `Merge branch '${target}' into ${source}\n`,
        author: body.author,
        files: body.files,
      });
    } catch (error) {
      if (error instanceof ExecutorError && REMOTE_REFUSALS.has(error.problem)) {
        await bestEffort(this.logger, `Branches of ${projectId} not fetched`, () =>
          this.repositories.fetch(projectId),
        );
      }
      throw error;
    }
    await this.branchCommits.follow(projectId, {
      branch: source,
      commit: resolved.commit,
      paths: body.files.map((file) => file.path),
    });
    return { branch: resolved.branch, commit: resolved.commit };
  }
}
