import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Db, draftsTable, environmentsTable } from "@repo/db";
import type { BranchDeletion, deleteBranchSchema, newBranchSchema } from "@repo/schemas";
import { and, count, eq } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import { bestEffort } from "#src/projects/background";
import { BranchCommits } from "#src/projects/branch-commits.service";
import { ExecutorClient, ExecutorError } from "#src/projects/executor-client";
import { MergeRequestsService } from "#src/projects/merge-requests.service";
import { RepositoryService } from "#src/projects/repository.service";

/**
 * Making a branch of a project, and deleting one (ADR 0029), once merged or given up: what it would
 * take with it, said first, then the deletion, on the remote too. Never the branch an environment
 * runs, nor one an open merge request needs.
 */
@Injectable()
export class BranchesService {
  private readonly logger = new Logger(BranchesService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(MergeRequestsService) private readonly requests: MergeRequestsService,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
  ) {}

  /**
   * Makes a branch at the head of another. The one an environment lacks, as its first promotion
   * makes it at a host, is refused what a merge into it is.
   */
  async create(projectId: string, body: z.output<typeof newBranchSchema>) {
    await this.repositories.existing(projectId);
    const [environment] = await this.db
      .select({ id: environmentsTable.id })
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.projectId, projectId), eq(environmentsTable.branch, body.name)),
      )
      .limit(1);
    if (environment && body.from !== body.name) {
      const compared = await this.executor.compare(projectId, body.from, body.name);
      await this.branchCommits.refuseUnwritten(projectId, compared);
    }
    return this.repositories.createBranch(projectId, body);
  }

  /** The numbers of the open requests that start from a branch or lead to it. */
  private async openRequests(projectId: string, branch: string) {
    const { requests } = await this.requests.list(projectId);
    return requests
      .filter((request) => request.state === "open")
      .filter((request) => request.source === branch || request.target === branch)
      .map((request) => request.number);
  }

  /** What deleting a branch would take with it: its own commits, and the drafts kept on it. */
  async deletion(projectId: string, branch: string): Promise<BranchDeletion> {
    await this.repositories.existing(projectId);
    const own = await this.executor.ownCommits(projectId, branch);
    const [drafts] = await this.db
      .select({ files: count() })
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch)));
    return {
      branch: own.branch,
      head: own.head,
      commits: { total: own.total, items: own.items },
      drafts: drafts?.files ?? 0,
      requests: await this.openRequests(projectId, branch),
    };
  }

  /**
   * Deletes a branch at the head the page showed, on the remote first when there is one. Its drafts
   * stay, found as those of any branch that is gone (ADR 0019). A remote that moved or refuses
   * leaves it, and the tool takes the remote's branches.
   */
  async delete(projectId: string, body: z.output<typeof deleteBranchSchema>) {
    await this.repositories.existing(projectId);
    const [environment] = await this.db
      .select({ name: environmentsTable.name })
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.projectId, projectId), eq(environmentsTable.branch, body.name)),
      )
      .limit(1);
    if (environment) {
      throw new ExecutorError(
        409,
        "branch_of_environment",
        `The branch ${body.name} is the one of ${environment.name}`,
      );
    }
    const requests = await this.openRequests(projectId, body.name);
    if (requests.length > 0) {
      throw new ExecutorError(
        409,
        "branch_in_request",
        `The branch ${body.name} is in ${requests.map((number) => `#${number}`).join(", ")}, still open`,
      );
    }
    try {
      return await this.repositories.deleteBranch(projectId, body);
    } catch (error) {
      if (error instanceof ExecutorError && error.problem === "remote_moved") {
        await bestEffort(this.logger, `Branches of ${projectId} not fetched`, () =>
          this.repositories.fetch(projectId),
        );
      }
      throw error;
    }
  }
}
