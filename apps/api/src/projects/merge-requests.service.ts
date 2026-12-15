import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Db, mergeRequestsTable } from "@repo/db";
import type {
  BranchComparison,
  MergeRequest,
  mergeMergeRequestSchema,
  newMergeRequestSchema,
} from "@repo/schemas";
import { and, desc, eq, sql } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import { isUniqueViolation } from "#src/postgres-errors";
import { bestEffort, inBackground } from "#src/projects/background";
import { BranchCommits } from "#src/projects/branch-commits.service";
import { DevService } from "#src/projects/dev.service";
import { ExecutorClient, ExecutorError } from "#src/projects/executor-client";
import { GiteaRequests, giteaRepository } from "#src/projects/gitea-requests";
import { gitHubRepository, GitHubRequests } from "#src/projects/github-requests";
import { gitLabProject, GitLabRequests } from "#src/projects/gitlab-requests";
import type { HostRequest, HostRequests } from "#src/projects/host-requests";
import { HostClient } from "#src/projects/repository-hosts";
import { RepositoryService } from "#src/projects/repository.service";

type Row = typeof mergeRequestsTable.$inferSelect;

/** The refusal of a second open request on the same two branches. */
const OPEN_PAIR_INDEX = "merge_requests_open_pair_index";

/** How many times a number taken by another request meanwhile is taken again. */
const NUMBER_ATTEMPTS = 5;

/** Two branches that merge into nothing: refused as the executor refuses their merge. */
const NOT_MERGEABLE: Record<
  Exclude<BranchComparison["state"], "fast_forward" | "merge">,
  (compared: BranchComparison, host: string) => ExecutorError
> = {
  up_to_date: (compared) =>
    new ExecutorError(409, "up_to_date", `The branch ${compared.target.name} has it all`),
  conflicts: (compared) =>
    new ExecutorError(
      409,
      "merge_conflict",
      `Merging ${compared.source.name} into ${compared.target.name} conflicts`,
      compared.conflicts,
    ),
  unrelated: () =>
    new ExecutorError(409, "unrelated_histories", "The branches have no commit in common"),
  absent: (compared, host) =>
    new ExecutorError(409, "target_absent", `${host} has no branch ${compared.target.name}`),
};

/** The pushes the server turned down or the branch it moved on: the tool takes its branches. */
const REMOTE_REFUSALS = new Set(["remote_moved", "remote_refused"]);

const viewOf = (row: Row): MergeRequest => ({
  number: row.number,
  title: row.title,
  source: row.source,
  target: row.target,
  state: row.state as MergeRequest["state"],
  author: { name: row.authorName, email: row.authorEmail },
  createdAt: row.createdAt.toISOString(),
  mergedAt: row.mergedAt?.toISOString() ?? null,
  closedAt: row.closedAt?.toISOString() ?? null,
  merge:
    row.mergeCommit === null || row.mergeMethod === null
      ? null
      : {
          by: { name: row.mergedByName ?? "", email: row.mergedByEmail ?? "" },
          commit: row.mergeCommit,
          method: row.mergeMethod as NonNullable<MergeRequest["merge"]>["method"],
        },
});

/**
 * The merge requests of a project (ADR 0029). The tool keeps those of a project without a remote,
 * or whose remote is a git server with none. A host it mirrors has its own, read there each time and
 * kept nowhere else: the pull requests of GitHub, Gitea and Forgejo, the merge requests of
 * GitLab.
 */
@Injectable()
export class MergeRequestsService {
  private readonly logger = new Logger(MergeRequestsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
    @Inject(DevService) private readonly dev: DevService,
    @Inject(HostClient) private readonly hosts: HostClient,
  ) {}

  /**
   * Where the requests of a project are: those of the host the tool mirrors, asked with the token of
   * the remote, or undefined for those the tool keeps. The host is recognized first when it is not
   * yet (424 when it cannot be asked).
   */
  private async mirror(projectId: string): Promise<HostRequests | undefined> {
    const host = await this.repositories.hostOf(projectId);
    if (host === null || host === "git") return undefined;
    const { remoteUrl, token } = await this.repositories.remoteAccess(projectId);
    switch (host) {
      case "github":
        return new GitHubRequests(this.hosts, gitHubRepository(remoteUrl), token);
      case "gitlab":
        return new GitLabRequests(this.hosts, gitLabProject(remoteUrl), token);
      case "gitea":
        return new GiteaRequests(this.hosts, "Gitea", giteaRepository(remoteUrl), token);
      case "forgejo":
        return new GiteaRequests(this.hosts, "Forgejo", giteaRepository(remoteUrl), token);
    }
  }

  /** A request of the host whose branch is one of the repository: a fork's is refused. */
  private branchesOf(mirror: HostRequests, request: HostRequest) {
    if (request.fork) {
      throw new ExecutorError(
        409,
        "fork_request",
        `#${request.view.number} comes from ${request.view.source}, a branch of another repository: see it on ${mirror.name}`,
      );
    }
    return request;
  }

  /** Request `number` of the host, open, and whose branch is one of the repository. */
  private async openRequest(mirror: HostRequests, number: number) {
    const request = await mirror.get(number);
    if (request.view.state !== "open") {
      throw new ExecutorError(409, "merge_request_closed", `#${number} is closed`);
    }
    return this.branchesOf(mirror, request);
  }

  private async row(projectId: string, number: number) {
    await this.repositories.existing(projectId);
    const [row] = await this.db
      .select()
      .from(mergeRequestsTable)
      .where(
        and(eq(mergeRequestsTable.projectId, projectId), eq(mergeRequestsTable.number, number)),
      );
    if (!row) throw new ExecutorError(404, "not_found", `No merge request #${number}`);
    return row;
  }

  /** The open ones first, then the merged and the closed, each the newest first. */
  async list(projectId: string) {
    await this.repositories.existing(projectId);
    const mirror = await this.mirror(projectId);
    if (mirror) return { requests: await mirror.list() };
    const rows = await this.db
      .select()
      .from(mergeRequestsTable)
      .where(eq(mergeRequestsTable.projectId, projectId))
      .orderBy(desc(sql`${mergeRequestsTable.state} = 'open'`), desc(mergeRequestsTable.number));
    return { requests: rows.map(viewOf) };
  }

  async get(projectId: string, number: number) {
    await this.repositories.existing(projectId);
    const mirror = await this.mirror(projectId);
    if (mirror) return (await mirror.get(number)).view;
    return viewOf(await this.row(projectId, number));
  }

  /**
   * Opens a request: its source must be there, its target may not (the merge makes it). One open
   * request per pair of branches: a second is refused (409 `merge_request_exists`), with the
   * number of the first.
   */
  async create(projectId: string, body: z.output<typeof newMergeRequestSchema>) {
    await this.repositories.existing(projectId);
    // Opened by the token's account: the host names who opens it, not the tool.
    const mirror = await this.mirror(projectId);
    if (mirror) return mirror.create(body);
    // The executor says whether the source is there and the names are branches git takes.
    await this.executor.compare(projectId, body.source, body.target);
    for (let attempt = 1; ; attempt++) {
      try {
        const [row] = await this.db
          .insert(mergeRequestsTable)
          .values({
            projectId,
            number: sql`(select coalesce(max(${mergeRequestsTable.number}), 0) + 1 from ${mergeRequestsTable} where ${mergeRequestsTable.projectId} = ${projectId})`,
            title: body.title,
            source: body.source,
            target: body.target,
            authorName: body.author.name,
            authorEmail: body.author.email,
          })
          .returning();
        return viewOf(row!);
      } catch (error) {
        if (isUniqueViolation(error, OPEN_PAIR_INDEX)) {
          const [open] = await this.db
            .select({ number: mergeRequestsTable.number })
            .from(mergeRequestsTable)
            .where(
              and(
                eq(mergeRequestsTable.projectId, projectId),
                eq(mergeRequestsTable.source, body.source),
                eq(mergeRequestsTable.target, body.target),
                eq(mergeRequestsTable.state, "open"),
              ),
            );
          throw new ExecutorError(
            409,
            "merge_request_exists",
            `#${open?.number ?? "?"} already merges ${body.source} into ${body.target}`,
          );
        }
        // Another request took the number meanwhile: the next one.
        if (isUniqueViolation(error) && attempt < NUMBER_ATTEMPTS) continue;
        throw error;
      }
    }
  }

  /**
   * What merging it would do and bring, read again each time: the branches move. A host's, on its
   * branches as they are, taken first. One the tool merged: what it brought, at the commits both
   * were at, whatever became of the branches since (409 `merge_not_kept` for one merged before
   * they were kept).
   */
  async compare(projectId: string, number: number) {
    await this.repositories.existing(projectId);
    const mirror = await this.mirror(projectId);
    if (mirror) {
      const request = this.branchesOf(mirror, await mirror.get(number));
      await this.repositories.fetch(projectId);
      return this.executor.compare(projectId, request.source, request.target);
    }
    const row = await this.row(projectId, number);
    if (row.state !== "merged") return this.executor.compare(projectId, row.source, row.target);
    if (row.mergedSource === null) {
      throw new ExecutorError(409, "merge_not_kept", `#${number} merged before this was kept`);
    }
    return this.executor.compare(projectId, row.source, row.target, {
      source: row.mergedSource,
      target: row.mergedTarget,
    });
  }

  /** The branches of an open request, both of the repository: 409 for any other. */
  async openBranches(projectId: string, number: number) {
    await this.repositories.existing(projectId);
    const mirror = await this.mirror(projectId);
    if (mirror) {
      const { source, target } = await this.openRequest(mirror, number);
      return { source, target };
    }
    const row = await this.row(projectId, number);
    if (row.state !== "open") {
      throw new ExecutorError(409, "merge_request_closed", `#${number} is ${row.state}`);
    }
    return { source: row.source, target: row.target };
  }

  /**
   * Whether its migrations apply once merged (K29), replayed by the executor on the branches as it
   * has them: those of a host were taken by the comparison. An open request only: 409 otherwise.
   */
  async checkMigrations(projectId: string, number: number) {
    const { source, target } = await this.openBranches(projectId, number);
    return this.executor.checkMigrations(projectId, source, target);
  }

  /**
   * Merges it on the heads the page showed (ADR 0029): a fast-forward, else a merge commit by the
   * person who merges, then the target pushed when there is a remote. A push the server refuses,
   * or a branch it moved, leaves the request open, and the tool takes the server's branches. The
   * target is then checked, and deployed again when Dev runs it, as after a commit. Refused for
   * tables whose migration is missing (`refuseUnwritten`).
   */
  async merge(projectId: string, number: number, body: z.output<typeof mergeMergeRequestSchema>) {
    await this.repositories.existing(projectId);
    const mirror = await this.mirror(projectId);
    if (mirror) return this.mergeOnHost(projectId, mirror, number, body);
    const row = await this.row(projectId, number);
    if (row.state !== "open") {
      throw new ExecutorError(409, "merge_request_closed", `#${number} is ${row.state}`);
    }
    const unwritten = await this.branchCommits.refuseUnwritten(
      projectId,
      await this.executor.compare(projectId, row.source, row.target),
    );
    let merged;
    try {
      merged = await this.repositories.mergeBranches(projectId, {
        source: row.source,
        target: row.target,
        expected: body.expected,
        // As git names a merge: conventions of commit titles leave such a title alone.
        message: `Merge branch '${row.source}' into ${row.target}\n\n${row.title}\n`,
        author: body.author,
      });
    } catch (error) {
      if (error instanceof ExecutorError && REMOTE_REFUSALS.has(error.problem)) {
        await bestEffort(this.logger, `Branches of ${projectId} not fetched`, () =>
          this.repositories.fetch(projectId),
        );
      }
      throw error;
    }
    // Merged, whatever happened to the request meanwhile: the target moved.
    const [updated] = await this.db
      .update(mergeRequestsTable)
      .set({
        state: "merged",
        mergedAt: new Date(),
        closedAt: null,
        mergedByName: body.author.name,
        mergedByEmail: body.author.email,
        mergeCommit: merged.commit,
        mergeMethod: merged.method,
        // The heads the merge was made on: the executor refuses any other.
        mergedSource: body.expected.source,
        mergedTarget: body.expected.target,
      })
      .where(eq(mergeRequestsTable.id, row.id))
      .returning();
    await this.afterMerge(projectId, row.target, merged.commit, unwritten);
    return viewOf(updated!);
  }

  /**
   * The target moved: checked, and deployed again when Dev runs it, as after a commit. The
   * migration its source lacked, it lacks too now: written there, or said there as it was on the
   * source, which holds Dev and what starts from this branch.
   */
  private async afterMerge(projectId: string, target: string, commit: string, unwritten: boolean) {
    if (unwritten) await this.branchCommits.writeMigration(projectId, { branch: target, commit });
    inBackground(this.logger, `Checks of ${projectId} on ${target} not started`, () =>
      this.executor.startChecks(projectId, target),
    );
    this.dev.inBackground(projectId, () => this.dev.redeploy(projectId, { branch: target }));
  }

  /**
   * Merges a request of a host as ADR 0029 says: a fast-forward by the host's own method, or, for a
   * host that has none, by a push of the target to the source's commit, never forced, which the host
   * then sees merged (GitHub's « Rebase and merge » would make new commits). A fast-forward the host
   * refuses, or two branches that went apart, go through its merge commit, its checks and
   * protections applied; its refusal is said as it gives it. On the heads the page read: taken from
   * the host first, and refused if either moved.
   */
  private async mergeOnHost(
    projectId: string,
    mirror: HostRequests,
    number: number,
    body: z.output<typeof mergeMergeRequestSchema>,
  ) {
    const request = await this.openRequest(mirror, number);
    const { source, target } = request;
    await this.repositories.fetch(projectId);
    const compared = await this.executor.compare(projectId, source, target);
    if (
      compared.source.head !== body.expected.source ||
      compared.target.head !== body.expected.target
    ) {
      throw new ExecutorError(409, "branch_moved", "A branch moved since it was read");
    }
    const unwritten = await this.branchCommits.refuseUnwritten(projectId, compared);
    const ofHost = async () => {
      const commit = await mirror.merge(number, compared.source.head);
      return { commit, method: "merge_commit" as const };
    };
    let merged: { commit: string; method: "fast_forward" | "merge_commit" };
    if (compared.state === "fast_forward") {
      try {
        const commit = mirror.fastForward
          ? await mirror.fastForward(number, compared.source.head)
          : await this.pushFastForward(projectId, source, target, body);
        merged = { commit, method: "fast_forward" };
      } catch (error) {
        if (
          !(error instanceof ExecutorError) ||
          !(REMOTE_REFUSALS.has(error.problem) || error.problem === "host_refused")
        ) {
          throw error;
        }
        // The tool's branches back to the host's, then the host's merge: refused if it moved.
        await this.repositories.fetch(projectId);
        if (error.problem === "remote_moved") throw error;
        merged = await ofHost();
      }
    } else if (compared.state === "merge") {
      merged = await ofHost();
    } else {
      // Nothing to merge, a conflict, no commit in common: as the executor refuses them.
      throw NOT_MERGEABLE[compared.state](compared, mirror.name);
    }
    await bestEffort(this.logger, `Branches of ${projectId} not fetched`, () =>
      this.repositories.fetch(projectId),
    );
    await this.afterMerge(projectId, target, merged.commit, unwritten);
    return {
      ...request.view,
      state: "merged" as const,
      mergedAt: new Date().toISOString(),
      closedAt: null,
      merge: { by: body.author, ...merged },
    };
  }

  /** Moves `target` to the head of `source` and pushes it, never forced. Gives the commit. */
  private async pushFastForward(
    projectId: string,
    source: string,
    target: string,
    body: z.output<typeof mergeMergeRequestSchema>,
  ) {
    const pushed = await this.repositories.mergeBranches(projectId, {
      source,
      target,
      expected: body.expected,
      message: `Merge branch '${source}' into ${target}`,
      author: body.author,
    });
    return pushed.commit;
  }

  /** Closes it without merging: 409 for one merged or closed already. */
  async close(projectId: string, number: number) {
    await this.repositories.existing(projectId);
    const mirror = await this.mirror(projectId);
    if (mirror) {
      // A fork's too: closing it needs none of its branch.
      const request = await mirror.get(number);
      if (request.view.state !== "open") {
        throw new ExecutorError(409, "merge_request_closed", `#${number} is closed`);
      }
      return mirror.close(number);
    }
    const row = await this.row(projectId, number);
    const [updated] = await this.db
      .update(mergeRequestsTable)
      .set({ state: "closed", closedAt: new Date() })
      .where(and(eq(mergeRequestsTable.id, row.id), eq(mergeRequestsTable.state, "open")))
      .returning();
    if (!updated) {
      // Merged or closed, maybe meanwhile: said as it is now.
      const now = await this.row(projectId, number);
      throw new ExecutorError(409, "merge_request_closed", `#${number} is ${now.state}`);
    }
    return viewOf(updated);
  }
}
