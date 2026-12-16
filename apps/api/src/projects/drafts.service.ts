import { createHash } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Db, draftsTable, environmentsTable } from "@repo/db";
import {
  type BlockingMigrations,
  type commitDraftsSchema,
  commitTitleProblem,
  type Draft,
  type DraftSummary,
  draftConflicts,
  MAX_DRAFT_LENGTH,
  type MigrationHint,
  type deleteFileSchema,
  type moveDraftSchema,
  type RepositorySearch,
  type saveDraftSchema,
  type saveDraftsSchema,
  type startChecksSchema,
  type startLockfileSchema,
  type startMigrationsSchema,
} from "@repo/schemas";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import { inBackground } from "#src/projects/background";
import { BranchCommits } from "#src/projects/branch-commits.service";
import { composeRenames } from "#src/projects/column-renames";
import { DevService } from "#src/projects/dev.service";
import { ExecutorClient, ExecutorError } from "#src/projects/executor-client";
import { RepositoryService } from "#src/projects/repository.service";

type Row = typeof draftsTable.$inferSelect;

const kindOf = (row: Row): DraftSummary["kind"] =>
  row.content === null ? "deleted" : row.baseSha === null ? "added" : "modified";

const draftOf = (row: Row): Draft => ({
  branch: row.branch,
  path: row.path,
  content: row.content,
  encoding: row.encoding,
  base: row.base,
  baseSha: row.baseSha,
  updatedAt: row.updatedAt.toISOString(),
  savedBy: row.savedBy,
  renames: row.renames,
});

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** A file whose imports the editor wrote again, as the API receives it. */
type Rewrite = z.output<typeof moveDraftSchema>["rewrites"][number];

/** What a draft holds, as a commit writes it: its text, or its bytes. */
const bytesOf = (content: string, encoding: Row["encoding"]) =>
  encoding === "base64" ? Buffer.from(content, "base64") : Buffer.from(content);

/** The id git gives a file as a blob: equal to the branch's, the file is the branch's. */
const blobOf = (bytes: Buffer) =>
  createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/**
 * The drafts of the editor (ADR 0019): kept by the platform, by branch and path, saved as they
 * are typed; merged with what the branch committed since; committed together, after which they go.
 */
@Injectable()
export class DraftsService {
  private readonly logger = new Logger(DraftsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(DevService) private readonly dev: DevService,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
  ) {}

  private where(projectId: string, branch: string, path: string) {
    return and(
      eq(draftsTable.projectId, projectId),
      eq(draftsTable.branch, branch),
      eq(draftsTable.path, path),
    );
  }

  /** The row as it was read: unchanged since, by its text and base (a timestamp read in
   * JavaScript loses its microseconds). */
  private unchanged(row: Row) {
    return and(
      this.where(row.projectId, row.branch, row.path),
      sql`${draftsTable.content} is not distinct from ${row.content}`,
      eq(draftsTable.base, row.base),
    );
  }

  private async row(projectId: string, branch: string, path: string) {
    const [row] = await this.db
      .select()
      .from(draftsTable)
      .where(this.where(projectId, branch, path));
    if (!row) throw new ExecutorError(404, "not_found", `No draft of ${path} on ${branch}`);
    return row;
  }

  /** The drafts of a branch, each with whether the branch changed its file since it started. */
  async list(projectId: string, branch: string) {
    await this.repositories.existing(projectId);
    const rows = await this.db
      .select()
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch)))
      // By code point, as git sorts paths: not by the collation of the database.
      .then((found) => found.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
    const status = await this.executor.status(projectId, {
      branch,
      paths: rows.map((row) => row.path),
    });
    const current = new Map(status.files.map((file) => [file.path, file.sha]));
    return {
      branch,
      head: status.head,
      drafts: rows.map((row) => ({
        path: row.path,
        kind: kindOf(row),
        encoding: row.encoding,
        base: row.base,
        baseSha: row.baseSha,
        updatedAt: row.updatedAt.toISOString(),
        savedBy: row.savedBy,
        stale: (current.get(row.path) ?? null) !== row.baseSha,
        conflicted: row.encoding === "utf-8" && draftConflicts(row.content ?? ""),
      })),
    };
  }

  /**
   * Starts the checks of a branch: with `drafts`, of its drafts over its head, each as it is saved
   * (a deleted file, a binary one); the commit alone otherwise, or when it has none.
   */
  async startChecks(projectId: string, body: z.output<typeof startChecksSchema>) {
    await this.repositories.existing(projectId);
    if (!body.drafts) return this.executor.startChecks(projectId, body.branch);
    const rows = await this.db
      .select({
        path: draftsTable.path,
        content: draftsTable.content,
        encoding: draftsTable.encoding,
        updatedAt: draftsTable.updatedAt,
      })
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, body.branch)));
    if (rows.length === 0) return this.executor.startChecks(projectId, body.branch);
    // By code point, as git sorts paths, so the job lists them as the commit would.
    const sorted = rows.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const savedAt = Math.max(...rows.map((row) => row.updatedAt.getTime()));
    return this.executor.startChecks(projectId, body.branch, {
      savedAt: new Date(savedAt).toISOString(),
      changes: sorted.map(({ path, content, encoding }) => ({ path, content, encoding })),
    });
  }

  /**
   * A search in the files of a branch, as the editor shows them: each draft of the branch in
   * place of its file, a deleted one hiding it. The executor reads and matches (Ctrl Maj F).
   */
  async search(projectId: string, query: RepositorySearch) {
    await this.repositories.existing(projectId);
    const drafts = await this.db
      .select({
        path: draftsTable.path,
        content: draftsTable.content,
        encoding: draftsTable.encoding,
      })
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, query.branch)));
    return this.executor.search(projectId, {
      ...query,
      // A binary draft hides its file, which the search leaves out as any binary file: its
      // base64 is no text to search.
      drafts: drafts.map(({ path, content, encoding }) => ({
        path,
        content: encoding === "base64" ? null : content,
      })),
    });
  }

  async get(projectId: string, branch: string, path: string) {
    await this.repositories.existing(projectId);
    return draftOf(await this.row(projectId, branch, path));
  }

  /**
   * Refuses a text typed over a draft that is no longer the one there (`previous`, the
   * `updatedAt` the tool gave it; null, no draft): another tab, or someone else, saved it since,
   * and the last save would win over a text the editor never showed. Locks the draft until the
   * transaction ends, so that no save lands between the check and the write. A draft gone since
   * is no conflict: the text typed makes it again.
   */
  private async refuseChanged(
    tx: Tx,
    projectId: string,
    branch: string,
    path: string,
    previous: string | null | undefined,
  ) {
    if (previous === undefined) return;
    const [current] = await tx
      .select({ updatedAt: draftsTable.updatedAt })
      .from(draftsTable)
      .where(this.where(projectId, branch, path))
      .for("update");
    // Compared as the tool gave it, in milliseconds: the same value read the same way.
    if (current && (previous === null || current.updatedAt.getTime() !== Date.parse(previous))) {
      throw new ExecutorError(
        409,
        "draft_changed",
        `The draft of ${path} on ${branch} was saved since it was read`,
      );
    }
  }

  /**
   * Saves a draft as it is typed: the last save wins, unless it says the draft it was typed over
   * (`previous`), which must still be the one there.
   */
  async save(projectId: string, body: z.output<typeof saveDraftSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const { previous, savedBy = null, renames, ...draft } = body;
    return this.db.transaction(async (tx) => {
      await this.refuseChanged(tx, projectId, draft.branch, draft.path, previous);
      const [held] = await tx
        .select({ renames: draftsTable.renames })
        .from(draftsTable)
        .where(this.where(projectId, draft.branch, draft.path))
        .for("update");
      const known = held?.renames ?? [];
      const [row] = await tx
        .insert(draftsTable)
        .values({ projectId, ...draft, savedBy, renames: composeRenames(known, renames) })
        .onConflictDoUpdate({
          target: [draftsTable.projectId, draftsTable.branch, draftsTable.path],
          set: {
            content: draft.content,
            encoding: draft.encoding,
            base: draft.base,
            baseSha: draft.baseSha,
            savedBy,
            renames: composeRenames(known, renames),
            updatedAt: sql`now()`,
          },
        })
        .returning();
      return draftOf(row!);
    });
  }

  /**
   * Saves drafts together, all or none: a new element and the files that list it. A draft that
   * creates its file is refused when the branch has the file at its head, or a draft has it: the
   * last save would win, over a file someone else made. One that says the draft it was written
   * over (`previous`) writes that draft again, refused when it was saved since: a module that only
   * a draft adds lists the new element too.
   */
  async saveMany(projectId: string, body: z.output<typeof saveDraftsSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    // A draft written over another one adds no file: its draft has it already.
    const creates = (draft: (typeof body.drafts)[number]) =>
      draft.baseSha === null && (draft.previous ?? null) === null;
    const created = body.drafts.filter(creates).map((draft) => draft.path);
    if (created.length > 0) {
      const status = await this.executor.status(projectId, {
        branch: body.branch,
        paths: created,
      });
      const onBranch = status.files.find((file) => file.sha !== null);
      if (onBranch) {
        throw new ExecutorError(
          409,
          "file_exists",
          `${onBranch.path} is on ${body.branch} already`,
        );
      }
    }
    return this.db.transaction(async (tx) => {
      const saved: Draft[] = [];
      for (const { previous, ...draft } of body.drafts) {
        await this.refuseChanged(tx, projectId, body.branch, draft.path, previous);
        const insert = tx.insert(draftsTable).values({ projectId, branch: body.branch, ...draft });
        // A file it creates: none of its drafts may be there, even one saved at the same time.
        const [row] = creates({ ...draft, previous })
          ? await insert.onConflictDoNothing().returning()
          : await insert
              .onConflictDoUpdate({
                target: [draftsTable.projectId, draftsTable.branch, draftsTable.path],
                set: {
                  content: draft.content,
                  encoding: "utf-8",
                  base: draft.base,
                  baseSha: draft.baseSha,
                  savedBy: null,
                  updatedAt: sql`now()`,
                },
              })
              .returning();
        if (!row) {
          // Thrown in the transaction: the drafts saved before it go too.
          throw new ExecutorError(
            409,
            "file_exists",
            `${draft.path} has a draft on ${body.branch} already`,
          );
        }
        saved.push(draftOf(row));
      }
      return { drafts: saved };
    });
  }

  /**
   * A file of the branch as a draft holds it: its text, or its bytes in base64 (a binary file, or
   * a text git does not read as UTF-8). Null content past the 2 MB a draft holds.
   */
  private async asDraft(projectId: string, branch: string, path: string) {
    let file;
    try {
      file = await this.executor.file(projectId, branch, path);
    } catch (error) {
      // The executor reads no file past 2 MB, text or bytes: too large for a draft.
      if (error instanceof ExecutorError && error.statusCode === 413) {
        return { content: null, encoding: "base64" as const };
      }
      throw error;
    }
    if (file.content !== null) return { content: file.content, encoding: "utf-8" as const };
    if (file.size > MAX_DRAFT_LENGTH) return { content: null, encoding: "base64" as const };
    const raw = await this.executor.raw(projectId, branch, path);
    return { content: raw.content, encoding: "base64" as const };
  }

  /**
   * Moves a file as drafts (F-deplacer), all or none. `to` gets the text the editor shows at
   * `from` (its draft's, or the branch's), or the bytes of a binary file; `from` is deleted from
   * the head, or its draft given up when only a draft added it. `to` must be free: no file of the branch, no draft, unless a draft
   * deletes the branch's file there; the move then puts it back with the text moved, as the
   * branch's when it is the same text. So the same move the other way undoes it.
   *
   * With it, the imports it breaks (F-deplacer), as the editor named them again: the text `to`
   * gets instead, and the files that import it, saved as they are typed, the last save winning.
   * One that the same move the other way puts back as the head has it has its draft given up.
   */
  async move(projectId: string, body: z.output<typeof moveDraftSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const { branch, from, to, rewrites } = body;
    const rewritten = rewrites.map((rewrite) => rewrite.path);
    const status = await this.executor.status(projectId, {
      branch,
      paths: [from, to, ...rewritten],
    });
    const shaOf = (path: string) => status.files.find((file) => file.path === path)?.sha ?? null;
    const [fromSha, toSha] = [shaOf(from), shaOf(to)];
    // Read before the transaction, which holds no lock while the executor answers.
    const onBranch = fromSha === null ? undefined : await this.asDraft(projectId, branch, from);
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(draftsTable)
        .where(
          and(
            eq(draftsTable.projectId, projectId),
            eq(draftsTable.branch, branch),
            inArray(draftsTable.path, [from, to, ...rewritten]),
          ),
        )
        .for("update");
      const fromRow = rows.find((row) => row.path === from);
      const toRow = rows.find((row) => row.path === to);

      let content: string;
      let encoding: Row["encoding"];
      if (fromRow) {
        if (fromRow.content === null) {
          throw new ExecutorError(404, "not_found", `${from} is deleted by a draft on ${branch}`);
        }
        ({ content, encoding } = fromRow);
      } else if (onBranch) {
        if (onBranch.content === null) {
          throw new ExecutorError(
            413,
            "too_large",
            `${from} is too large for a draft: more than 2 MB`,
          );
        }
        ({ content, encoding } = onBranch);
      } else {
        throw new ExecutorError(404, "not_found", `No file ${from} on ${branch}`);
      }
      if (body.content !== undefined) {
        if (encoding === "base64") {
          throw new ExecutorError(
            400,
            "invalid",
            `${from} is no text: it has no imports to rewrite`,
          );
        }
        content = body.content;
      }
      const taken = (by: string) =>
        new ExecutorError(409, "file_exists", `${to} ${by} on ${branch} already`);
      if (toRow && toRow.content !== null) throw taken("has a draft");
      if (!toRow && toSha !== null) throw taken("is");

      // `to`: new, or the branch's file a draft deleted, put back.
      let moved: Draft | null = null;
      const renames = fromRow?.renames ?? [];
      if (toRow && toSha !== null && blobOf(bytesOf(content, encoding)) === toSha) {
        await tx.delete(draftsTable).where(this.where(projectId, branch, to));
      } else if (toRow) {
        const [row] = await tx
          .update(draftsTable)
          .set({
            content,
            encoding,
            base: status.head,
            baseSha: toSha,
            savedBy: null,
            renames,
            updatedAt: sql`now()`,
          })
          .where(this.where(projectId, branch, to))
          .returning();
        moved = draftOf(row!);
      } else {
        // No row to lock: a draft saved there meanwhile is not written over.
        const [row] = await tx
          .insert(draftsTable)
          .values({
            projectId,
            branch,
            path: to,
            content,
            encoding,
            base: status.head,
            baseSha: null,
            renames,
          })
          .onConflictDoNothing()
          .returning();
        if (!row) throw taken("has a draft");
        moved = draftOf(row);
      }

      // `from`: deleted from the head, or, not on the branch, its draft given up.
      const left = await this.deleteIn(tx, projectId, branch, from, status.head, fromSha);
      // The files whose imports name it at its new place.
      const saved = await this.rewriteIn(tx, projectId, branch, rewrites, shaOf);
      return { from: left, to: moved, rewritten: saved };
    });
  }

  /**
   * Deletes a file as a draft (F-deplacer), all or none: from the head, or, not on the branch, its
   * draft given up; a draft that changed it gives way to the deletion. With it, the files that
   * listed it, as the editor wrote them again without it, saved as {@link move} saves the files it
   * rewrote. A file that is not there, or that a draft deletes already, is not found.
   */
  async deleteFile(projectId: string, body: z.output<typeof deleteFileSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const { branch, path, rewrites, deletes } = body;
    const status = await this.executor.status(projectId, {
      branch,
      paths: [path, ...deletes, ...rewrites.map((rewrite) => rewrite.path)],
    });
    const shaOf = (file: string) => status.files.find((one) => one.path === file)?.sha ?? null;
    return this.db.transaction(async (tx) => {
      // Each there, from the branch or a draft, before any is deleted: all or none.
      for (const file of [path, ...deletes]) {
        await this.refuseGone(tx, projectId, branch, file, shaOf(file));
      }
      const file = await this.deleteIn(tx, projectId, branch, path, status.head, shaOf(path));
      const deleted: { path: string; draft: Draft | null }[] = [];
      for (const other of deletes) {
        const draft = await this.deleteIn(tx, projectId, branch, other, status.head, shaOf(other));
        deleted.push({ path: other, draft });
      }
      const rewritten = await this.rewriteIn(tx, projectId, branch, rewrites, shaOf);
      return { file, rewritten, deleted };
    });
  }

  /**
   * A 404 for a file a deletion cannot take: one a draft deletes already, or one neither the
   * branch (`sha` null) nor a draft has. Its draft is locked until the transaction ends.
   */
  private async refuseGone(
    tx: Tx,
    projectId: string,
    branch: string,
    path: string,
    sha: string | null,
  ) {
    const [row] = await tx
      .select()
      .from(draftsTable)
      .where(this.where(projectId, branch, path))
      .for("update");
    if (row?.content === null) {
      throw new ExecutorError(404, "not_found", `${path} is deleted by a draft on ${branch}`);
    }
    if (!row && sha === null) {
      throw new ExecutorError(404, "not_found", `No file ${path} on ${branch}`);
    }
  }

  /**
   * A file deleted as a draft, in a transaction: from the head (`sha`, its blob there), or, not on
   * the branch (`sha` null), its draft given up. Its draft then, none for one given up.
   */
  private async deleteIn(
    tx: Tx,
    projectId: string,
    branch: string,
    path: string,
    head: string,
    sha: string | null,
  ): Promise<Draft | null> {
    if (sha === null) {
      await tx.delete(draftsTable).where(this.where(projectId, branch, path));
      return null;
    }
    const values = {
      content: null,
      encoding: "utf-8" as const,
      base: head,
      baseSha: sha,
      savedBy: null,
      renames: [],
      updatedAt: sql`now()`,
    };
    const [row] = await tx
      .insert(draftsTable)
      .values({ projectId, branch, path, ...values })
      .onConflictDoUpdate({
        target: [draftsTable.projectId, draftsTable.branch, draftsTable.path],
        set: values,
      })
      .returning();
    return draftOf(row!);
  }

  /**
   * Files whose imports the editor wrote again, saved in a transaction as they are typed, the last
   * save winning; one that comes back to the text of the head (`shaOf` its blob there) has its
   * draft given up. Their drafts, in the order given, null for one given up.
   */
  private async rewriteIn(
    tx: Tx,
    projectId: string,
    branch: string,
    rewrites: readonly Rewrite[],
    shaOf: (path: string) => string | null,
  ) {
    const saved: { path: string; draft: Draft | null }[] = [];
    for (const rewrite of rewrites) {
      const headSha = shaOf(rewrite.path);
      if (headSha !== null && blobOf(bytesOf(rewrite.content, "utf-8")) === headSha) {
        await tx.delete(draftsTable).where(this.where(projectId, branch, rewrite.path));
        saved.push({ path: rewrite.path, draft: null });
        continue;
      }
      const values = {
        content: rewrite.content,
        encoding: "utf-8" as const,
        base: rewrite.base,
        baseSha: rewrite.baseSha,
        savedBy: null,
        updatedAt: sql`now()`,
      };
      const [row] = await tx
        .insert(draftsTable)
        .values({ projectId, branch, path: rewrite.path, ...values })
        .onConflictDoUpdate({
          target: [draftsTable.projectId, draftsTable.branch, draftsTable.path],
          set: values,
        })
        .returning();
      saved.push({ path: rewrite.path, draft: draftOf(row!) });
    }
    return saved;
  }

  /**
   * The branches drafts are kept on that the repository no longer has: deleted, or renamed, in git
   * or in the tool (ADR 0019). Their drafts would be found nowhere else.
   */
  async gone(projectId: string) {
    await this.repositories.existing(projectId);
    const kept = await this.db
      .select({
        branch: draftsTable.branch,
        files: sql<number>`count(*)::int`,
        updatedAt: sql<Date>`max(${draftsTable.updatedAt})`.mapWith(draftsTable.updatedAt),
      })
      .from(draftsTable)
      .where(eq(draftsTable.projectId, projectId))
      .groupBy(draftsTable.branch);
    if (kept.length === 0) return { branches: [] };
    const workspace = await this.executor.describeWorkspace(projectId);
    const branches = new Set(workspace.branches.map((branch) => branch.name));
    return {
      branches: kept
        .filter((row) => !branches.has(row.branch))
        .map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() }))
        // By code point, as git sorts names.
        .toSorted((a, b) => (a.branch < b.branch ? -1 : a.branch > b.branch ? 1 : 0)),
    };
  }

  /**
   * Moves every draft of a branch to another one the repository has, with the commit each was
   * started from: those the branch changed since are merged there, as any draft behind its branch.
   * None moves if the other branch has a draft of one of their files.
   */
  async rebranch(projectId: string, from: string, to: string) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, to);
    const workspace = await this.executor.describeWorkspace(projectId);
    if (!workspace.branches.some((branch) => branch.name === to)) {
      throw new ExecutorError(404, "not_found", `No branch ${to}`);
    }
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ branch: draftsTable.branch, path: draftsTable.path })
        .from(draftsTable)
        .where(and(eq(draftsTable.projectId, projectId), inArray(draftsTable.branch, [from, to])))
        .for("update");
      const there = new Set(rows.filter((row) => row.branch === to).map((row) => row.path));
      const both = rows.filter((row) => row.branch === from && there.has(row.path));
      if (both.length > 0) {
        throw new ExecutorError(
          409,
          "file_exists",
          `${to} has a draft of ${both.map((row) => row.path).join(", ")} already`,
        );
      }
      const moved = await tx
        .update(draftsTable)
        .set({ branch: to })
        .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, from)))
        .returning({ path: draftsTable.path });
      return { moved: moved.length };
    });
  }

  /** Gives up every draft of a branch: what « Abandonner » does for a branch that is gone. */
  async discardBranch(projectId: string, branch: string) {
    await this.repositories.existing(projectId);
    await this.db
      .delete(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch)));
  }

  /** Gives up a draft: the file is as the branch has it. */
  async discard(projectId: string, branch: string, path: string) {
    await this.repositories.existing(projectId);
    await this.db.delete(draftsTable).where(this.where(projectId, branch, path));
  }

  /**
   * Merges a draft with the file at the head of its branch: its base moves to the head. A
   * deletion keeps deleting the file as it is now; a file the branch deleted is created again.
   * The bytes of a binary file are not merged line by line: as a deletion, the draft keeps
   * replacing the file, whatever the branch made of it.
   */
  async merge(projectId: string, branch: string, path: string) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, branch);
    const row = await this.row(projectId, branch, path);
    let content = row.content;
    let conflicts = 0;
    let deleted = false;
    let head: string;
    let sha: string | null;
    if (row.content === null || row.encoding === "base64") {
      const status = await this.executor.status(projectId, { branch, paths: [path] });
      head = status.head;
      sha = status.files[0]?.sha ?? null;
      deleted = sha === null;
      if (sha === null && row.content === null) {
        // The branch deleted it too: nothing left to draft.
        await this.db.delete(draftsTable).where(this.where(projectId, branch, path));
        return {
          conflicts: 0,
          deleted: true,
          draft: { ...draftOf(row), base: head, baseSha: null },
        };
      }
    } else {
      const merged = await this.executor.merge(projectId, {
        branch,
        path,
        base: row.base,
        content: row.content,
      });
      ({ head, sha, conflicts, deleted } = merged);
      content = merged.content;
    }
    const [updated] = await this.db
      .update(draftsTable)
      .set({ content, base: head, baseSha: sha, savedBy: null, updatedAt: sql`now()` })
      .where(this.unchanged(row))
      .returning();
    if (!updated) {
      throw new ExecutorError(
        409,
        "branch_moved",
        "The draft changed during the merge: merge it again",
      );
    }
    return { conflicts, deleted, draft: draftOf(updated) };
  }

  /**
   * Commits drafts of a branch on its head, if none is behind the branch nor holds conflict
   * markers; then they go, unless one was saved again meanwhile.
   */
  async commit(projectId: string, body: z.output<typeof commitDraftsSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const convention = await this.repositories.commitConvention(projectId);
    const problem = commitTitleProblem(body.message, convention);
    if (problem !== undefined) {
      const said = convention.kind === "pattern" ? convention.pattern : undefined;
      throw new ExecutorError(400, "commit_convention", problem, undefined, said);
    }
    const paths = [...new Set(body.paths)];
    const rows = await this.db
      .select()
      .from(draftsTable)
      .where(
        and(
          eq(draftsTable.projectId, projectId),
          eq(draftsTable.branch, body.branch),
          inArray(draftsTable.path, paths),
        ),
      );
    if (rows.length !== paths.length) {
      const known = new Set(rows.map((row) => row.path));
      throw new ExecutorError(
        404,
        "not_found",
        `No draft of ${paths.filter((path) => !known.has(path)).join(", ")}`,
      );
    }
    const conflicted = rows.filter(
      (row) => row.encoding === "utf-8" && draftConflicts(row.content ?? ""),
    );
    if (conflicted.length > 0) {
      throw new ExecutorError(
        409,
        "draft_conflicts",
        `Conflicts to settle in ${conflicted.map((row) => row.path).join(", ")}`,
      );
    }
    const status = await this.executor.status(projectId, { branch: body.branch, paths });
    const current = new Map(status.files.map((file) => [file.path, file.sha]));
    const stale = rows.filter((row) => (current.get(row.path) ?? null) !== row.baseSha);
    if (stale.length > 0) {
      throw new ExecutorError(
        409,
        "draft_stale",
        `The branch changed ${stale.map((row) => row.path).join(", ")} since: merge first`,
      );
    }
    // The empty `.gitkeep` that « Nouveau dossier » writes holds a folder git would not keep: once
    // the commit adds another file under that folder, it holds nothing, and it went in all the
    // same (test of 2026-12-13, J41). Left out, its draft is given up with the others.
    const kept = rows.filter((row) => !holdsOnlyAFolder(row, rows));
    const result = await this.repositories.commit(projectId, {
      branch: body.branch,
      parent: status.head,
      message: body.message,
      author: body.author,
      // A text goes as it always did; the executor reads a text when nothing says otherwise.
      changes: kept.map((row) => ({
        path: row.path,
        content: row.content,
        ...(row.encoding === "base64" && { encoding: "base64" as const }),
      })),
    });
    // What was saved again during the commit stays a draft, behind the branch now.
    await this.db.transaction(async (tx) => {
      for (const row of rows) {
        await tx.delete(draftsTable).where(this.unchanged(row));
      }
    });
    await this.branchCommits.follow(projectId, {
      branch: body.branch,
      commit: result.commit,
      paths: rows.map((row) => row.path),
      renames: rows.flatMap((row) => row.renames),
    });
    return { ...result, committed: kept.map((row) => row.path).toSorted() };
  }

  /**
   * Writes the migration of a branch again, with the answers to what drizzle-kit asked: whether a
   * new table or column is one gone renamed, or a new one. Committed by the tool, then the checks
   * and Dev, which the executor runs after it, as after a commit that changed the tables. Not on a
   * protected branch, which the tool commits nothing on. `repair` puts the migrations of two
   * branches in a row first (test of 2026-12-15, L1); `remove` takes out those that block Dev,
   * which no environment has applied (L6).
   */
  async migrate(projectId: string, body: z.output<typeof startMigrationsSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    if (body.remove) {
      const heldBy = await this.migrationsElsewhere(projectId, body.branch, body.remove);
      if (heldBy !== null) {
        throw new ExecutorError(
          409,
          "migrations_elsewhere",
          `${heldBy} may have applied one of these migrations`,
        );
      }
    }
    const job = await this.repositories.startMigrations(
      projectId,
      body.branch,
      migrationMessage(body.hints),
      {
        hints: body.hints,
        ...(body.repair ? { repair: { message: "chore: put the migrations in a row" } } : {}),
        ...(body.remove
          ? { remove: { message: removalMessage(body.remove), migrations: body.remove } }
          : {}),
      },
    );
    this.checkAndDeploy(projectId, body.branch);
    return job;
  }

  /**
   * The migration of a branch that does not apply in its Dev, and those to remove for the next to
   * go. None for a project with no Dev, or a branch that is not there.
   */
  async blockingMigrations(projectId: string, branch: string): Promise<BlockingMigrations> {
    await this.repositories.existing(projectId);
    try {
      const blocking = await this.executor.blockingMigrations(projectId, branch);
      return {
        ...blocking,
        heldBy: await this.migrationsElsewhere(projectId, branch, blocking.migrations),
      };
    } catch (error) {
      if (!(error instanceof ExecutorError && error.problem === "not_found")) throw error;
      return { failed: null, migrations: [], heldBy: null };
    }
  }

  /**
   * The environment that may have applied one of these migrations, if any: one the tool does not
   * deploy, whose branch has it. Dev says what it applied; Local is the machine of the person, who
   * is told.
   */
  private async migrationsElsewhere(projectId: string, branch: string, names: string[]) {
    if (names.length === 0) return null;
    const environments = await this.db
      .select({ name: environmentsTable.name, branch: environmentsTable.branch })
      .from(environmentsTable)
      .where(
        and(
          eq(environmentsTable.projectId, projectId),
          eq(environmentsTable.deployedByTool, false),
          eq(environmentsTable.readByBrowser, false),
        ),
      )
      .orderBy(environmentsTable.createdAt);
    const paths = names.map((name) => `packages/db/migrations/${name}/migration.sql`);
    for (const environment of environments) {
      if (environment.branch === null) continue;
      if (environment.branch === branch) return environment.name;
      try {
        const { files } = await this.executor.status(projectId, {
          branch: environment.branch,
          paths,
        });
        if (files.some((file) => file.sha !== null)) return environment.name;
      } catch (error) {
        // Its branch is not there yet: it runs nothing of this repository.
        if (!(error instanceof ExecutorError && error.problem === "not_found")) throw error;
      }
    }
    return null;
  }

  /**
   * Writes the lockfile of a branch again, after a registry that did not answer, then its checks and
   * Dev, as after the commit that asked for it. Not on a protected branch either.
   */
  async lock(projectId: string, { branch }: z.output<typeof startLockfileSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, branch);
    const job = await this.repositories.startLockfile(projectId, branch, "chore: package versions");
    this.checkAndDeploy(projectId, branch);
    return job;
  }

  /** The checks of a branch and Dev, after a job that commits on it: the executor runs them next. */
  private checkAndDeploy(projectId: string, branch: string) {
    inBackground(this.logger, `Checks of ${projectId} on ${branch} not started`, () =>
      this.executor.startChecks(projectId, branch),
    );
    this.dev.inBackground(projectId, () => this.dev.redeploy(projectId, { branch }));
  }
}

/** A thing of the schema as a sentence names it: its table and its name, the schema if not public. */
const schemaName = (entity: string[]) => entity.join(".").replace(/^public\./, "");

/** The message of a migration written with answers: what was renamed, what is new. */
function migrationMessage(hints: MigrationHint[]) {
  const renamed = hints.flatMap((hint) =>
    hint.type === "rename" ? [`${schemaName(hint.from)} → ${schemaName(hint.to)}`] : [],
  );
  const created = hints.flatMap((hint) =>
    hint.type === "create" ? [schemaName(hint.entity)] : [],
  );
  return [
    "chore: database migration",
    ...(hints.length > 0 ? [""] : []),
    ...(renamed.length > 0 ? [`Renamed: ${renamed.join(", ")}`] : []),
    ...(created.length > 0 ? [`Added: ${created.join(", ")}`] : []),
  ].join("\n");
}

/** The message of the commit that removes migrations: which ones. */
const removalMessage = (names: string[]) =>
  [
    "chore: remove the migrations that block Dev",
    "",
    "No environment applied them:",
    ...names.map((name) => `- ${name}`),
  ].join("\n");

/**
 * Whether `row` adds the empty `.gitkeep` of a folder that another file added by the same commit
 * holds already: a `.gitkeep` written by hand, with a text, is the project's own and goes.
 */
function holdsOnlyAFolder(row: Row, rows: readonly Row[]) {
  if (row.baseSha !== null || row.content !== "" || !row.path.endsWith("/.gitkeep")) return false;
  const folder = row.path.slice(0, -".gitkeep".length);
  return rows.some(
    (other) =>
      other !== row &&
      other.baseSha === null &&
      other.content !== null &&
      other.path.startsWith(folder),
  );
}
