import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Db, mergeRequestsTable } from "@repo/db";
import type {
  MergeRequest,
  mergeMergeRequestSchema,
  newMergeRequestSchema,
  RepositoryHost,
} from "@repo/schemas";
import { and, desc, eq, sql } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import { isUniqueViolation } from "#src/postgres-errors";
import { bestEffort, inBackground } from "#src/projects/background";
import { DevService } from "#src/projects/dev.service";
import { ExecutorClient, ExecutorError } from "#src/projects/executor-client";
import { RepositoryService } from "#src/projects/repository.service";

type Row = typeof mergeRequestsTable.$inferSelect;

/** The refusal of a second open request on the same two branches. */
const OPEN_PAIR_INDEX = "merge_requests_open_pair_index";

/** How many times a number taken by another request meanwhile is taken again. */
const NUMBER_ATTEMPTS = 5;

/** The hosts whose own requests the tool will mirror, by the name the console gives them. */
const HOST_NAMES: Record<Exclude<RepositoryHost, "git">, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  gitea: "Gitea",
  forgejo: "Forgejo",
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
 * The merge requests the tool keeps (ADR 0029): those of a project without a remote, or whose
 * remote is a git server with none. A project whose host has its own gets none here: until its
 * mirror is built, the console sends people to the host, and the tool never merges in its place.
 */
@Injectable()
export class MergeRequestsService {
  private readonly logger = new Logger(MergeRequestsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(DevService) private readonly dev: DevService,
  ) {}

  /**
   * The repository of a project whose requests the tool keeps: 409 `host_requests` for a host
   * that has its own, recognized first when it is not yet (502 when it cannot be asked).
   */
  private async kept(projectId: string) {
    const host = await this.repositories.hostOf(projectId);
    if (host !== null && host !== "git") {
      throw new ExecutorError(
        409,
        "host_requests",
        `The merge requests of this repository are those of ${HOST_NAMES[host]}: open them there`,
      );
    }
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
    const rows = await this.db
      .select()
      .from(mergeRequestsTable)
      .where(eq(mergeRequestsTable.projectId, projectId))
      .orderBy(desc(sql`${mergeRequestsTable.state} = 'open'`), desc(mergeRequestsTable.number));
    return { requests: rows.map(viewOf) };
  }

  async get(projectId: string, number: number) {
    return viewOf(await this.row(projectId, number));
  }

  /**
   * Opens a request: its source must be there, its target may not (the merge makes it). One open
   * request per pair of branches: a second is refused (409 `merge_request_exists`), with the
   * number of the first.
   */
  async create(projectId: string, body: z.output<typeof newMergeRequestSchema>) {
    await this.repositories.existing(projectId);
    await this.kept(projectId);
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

  /** What merging it would do and bring, read again each time: the branches move. */
  async compare(projectId: string, number: number) {
    const row = await this.row(projectId, number);
    return this.executor.compare(projectId, row.source, row.target);
  }

  /**
   * Merges it on the heads the page showed (ADR 0029): a fast-forward, else a merge commit by the
   * person who merges, then the target pushed when there is a remote. A push the server refuses,
   * or a branch it moved, leaves the request open, and the tool takes the server's branches. The
   * target is then checked, and deployed again when Dev runs it, as after a commit.
   */
  async merge(projectId: string, number: number, body: z.output<typeof mergeMergeRequestSchema>) {
    const row = await this.row(projectId, number);
    if (row.state !== "open") {
      throw new ExecutorError(409, "merge_request_closed", `#${number} is ${row.state}`);
    }
    await this.kept(projectId);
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
      })
      .where(eq(mergeRequestsTable.id, row.id))
      .returning();
    inBackground(this.logger, `Checks of ${projectId} on ${row.target} not started`, () =>
      this.executor.startChecks(projectId, row.target),
    );
    this.dev.inBackground(projectId, () => this.dev.redeploy(projectId, { branch: row.target }));
    return viewOf(updated!);
  }

  /** Closes it without merging: 409 for one merged or closed already. */
  async close(projectId: string, number: number) {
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
