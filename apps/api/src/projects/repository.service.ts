import { existsSync } from "node:fs";
import { join } from "node:path";

import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { applicationsTable, type Db, projectsTable, repositoriesTable } from "@repo/db";
import { DefinitionError, projectName, starterFiles } from "@repo/generator";
import type {
  createRepositorySchema,
  newBranchSchema,
  Repository,
  remoteSchema,
} from "@repo/schemas";
import { and, asc, eq } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import {
  ExecutorClient,
  type ExecutorCommit,
  ExecutorError,
  type ExecutorWorkspace,
} from "#src/projects/executor-client";
import { KeyVault, repositoryBinding } from "#src/projects/key-vault";

/**
 * The base of the generator, which the bundled API ships next to itself (rspack.config.ts). From
 * the sources, as in the tests, the generator finds its own.
 */
const BUNDLED_BASE = join(import.meta.dirname, "generator-base");

/** Who commits what the platform writes itself, such as the monorepo a project starts from. */
export const PLATFORM_AUTHOR = { name: "Outil no-code", email: "nocode@localhost" };
export const STARTER_MESSAGE = "chore: monorepo de départ";
export const MIGRATION_MESSAGE = "chore: première migration de la base";

type Row = typeof repositoriesTable.$inferSelect;

/**
 * The repository of each project: the executor holds it, the platform keeps its address and its
 * token, sealed. Every action goes through the executor's closed list; the token goes with the
 * one request that needs it.
 */
@Injectable()
export class RepositoryService {
  private readonly base = existsSync(BUNDLED_BASE) ? BUNDLED_BASE : undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KeyVault) private readonly vault: KeyVault,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
  ) {}

  private async project(projectId: string) {
    const [project] = await this.db
      .select({ id: projectsTable.id, name: projectsTable.name, slug: projectsTable.slug })
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId));
    if (!project) throw new NotFoundException("No such project");
    return project;
  }

  private async row(projectId: string) {
    const [row] = await this.db
      .select()
      .from(repositoriesTable)
      .where(eq(repositoriesTable.projectId, projectId));
    return row;
  }

  /** The repository of a project that has one: 404 for a project without. */
  async existing(projectId: string) {
    await this.project(projectId);
    const row = await this.row(projectId);
    if (!row) throw new ExecutorError(404, "not_found", "The project has no repository yet");
    return row;
  }

  private withRemote(row: Row) {
    if (row.remoteUrl === null) {
      throw new ExecutorError(409, "no_remote", "The project has no remote repository");
    }
    return { ...row, remoteUrl: row.remoteUrl };
  }

  /** The token of the remote, opened for the one request that needs it. */
  private token(row: Row) {
    if (row.token === null || row.remoteUrl === null) return undefined;
    try {
      return this.vault.open(row.token, repositoryBinding(row.projectId, row.remoteUrl));
    } catch {
      throw new ExecutorError(
        502,
        "remote_auth",
        "The token kept for this repository no longer opens (another ENVIRONMENT_KEYS_SECRET?): replace it",
      );
    }
  }

  private sealed(projectId: string, url: string, token: string | undefined) {
    return token === undefined
      ? { token: null, tokenHint: null, tokenSetAt: null }
      : {
          token: this.vault.seal(token, repositoryBinding(projectId, url)),
          tokenHint: token.slice(-4),
          tokenSetAt: new Date(),
        };
  }

  private view(row: Row | undefined, workspace: ExecutorWorkspace | null): Repository {
    if (!row) return { createdAt: null, remote: null, fetchedAt: null, workspace: null };
    return {
      createdAt: row.createdAt.toISOString(),
      remote:
        row.remoteUrl === null
          ? null
          : {
              url: row.remoteUrl,
              tokenHint: row.tokenHint,
              tokenSetAt: row.tokenSetAt?.toISOString() ?? null,
            },
      fetchedAt: row.fetchedAt?.toISOString() ?? null,
      workspace:
        workspace === null
          ? null
          : { defaultBranch: workspace.defaultBranch, branches: workspace.branches },
    };
  }

  /** What the executor holds, or null when it does not answer: the page still shows the rest. */
  private async workspaceOf(projectId: string) {
    try {
      return await this.executor.describeWorkspace(projectId);
    } catch (error) {
      if (
        error instanceof ExecutorError &&
        (error.problem === "executor_unavailable" || error.problem === "not_found")
      ) {
        return null;
      }
      throw error;
    }
  }

  async get(projectId: string) {
    await this.project(projectId);
    const row = await this.row(projectId);
    return this.view(row, row ? await this.workspaceOf(projectId) : null);
  }

  /** The application of the starter: the first API the project declares, or `api`. */
  private async starterApp(projectId: string) {
    const [first] = await this.db
      .select({ slug: applicationsTable.slug })
      .from(applicationsTable)
      .where(and(eq(applicationsTable.projectId, projectId), eq(applicationsTable.type, "api")))
      .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id))
      .limit(1);
    return first?.slug ?? "api";
  }

  /** A workspace for the project, after one a crash left without its row. */
  private async newWorkspace(
    projectId: string,
    input: Parameters<ExecutorClient["createWorkspace"]>[1],
  ) {
    try {
      return await this.executor.createWorkspace(projectId, input);
    } catch (error) {
      if (!(error instanceof ExecutorError && error.problem === "workspace_exists")) throw error;
      // No row: the platform never finished making it, and nothing else knows it.
      await this.executor.deleteWorkspace(projectId);
      return this.executor.createWorkspace(projectId, input);
    }
  }

  /**
   * Gives a project its repository: a new monorepo, committed on `defaultBranch` and pushed to an
   * empty remote if one is given, or a remote as it is. A failure leaves no workspace behind.
   */
  async create(projectId: string, body: z.output<typeof createRepositorySchema>) {
    const project = await this.project(projectId);
    if (await this.row(projectId)) {
      throw new ExecutorError(409, "workspace_exists", "The project has a repository already");
    }
    let workspace: ExecutorWorkspace;
    if (body.start === "remote") {
      workspace = await this.newWorkspace(projectId, {
        defaultBranch: body.defaultBranch,
        remote: body.remote!,
      });
    } else {
      await this.newWorkspace(projectId, { defaultBranch: body.defaultBranch });
      try {
        const title = projectName(project.name) === "" ? project.slug : project.name;
        let files;
        try {
          files = await starterFiles(title, await this.starterApp(projectId), { base: this.base });
        } catch (error) {
          if (error instanceof DefinitionError) {
            throw new ExecutorError(400, "invalid", error.message);
          }
          throw error;
        }
        await this.executor.commit(projectId, {
          branch: body.defaultBranch,
          parent: null,
          message: STARTER_MESSAGE,
          author: PLATFORM_AUTHOR,
          changes: files.map(({ path, content }) => ({ path, content })),
        });
        workspace = body.remote
          ? await this.executor.linkRemote(projectId, body.remote)
          : await this.executor.describeWorkspace(projectId);
      } catch (error) {
        await this.executor.deleteWorkspace(projectId).catch(() => undefined);
        throw error;
      }
    }
    const url = body.remote?.url ?? null;
    try {
      const [row] = await this.db
        .insert(repositoriesTable)
        .values({
          projectId,
          remoteUrl: url,
          ...(url === null ? {} : this.sealed(projectId, url, body.remote?.token)),
          fetchedAt: url === null ? null : new Date(),
        })
        .returning();
      if (body.start === "empty") {
        // The first migration of its tables, as pnpm bootstrap writes it on a developer's
        // machine: the executor writes it with the project's own drizzle-kit, and commits it
        // after the starter, in the background. Dev needs it to build.
        this.executor
          .startMigrations(projectId, {
            branch: body.defaultBranch,
            name: "init",
            message: MIGRATION_MESSAGE,
            author: PLATFORM_AUTHOR,
            token: body.remote?.token,
          })
          .catch(() => undefined);
      }
      return this.view(row, workspace);
    } catch (error) {
      // The project went meanwhile, or another request made its repository first.
      await this.executor.deleteWorkspace(projectId).catch(() => undefined);
      throw error;
    }
  }

  /** Links an empty remote to a project whose code lives in the executor only, and pushes it. */
  async linkRemote(projectId: string, remote: z.output<typeof remoteSchema>) {
    const row = await this.existing(projectId);
    if (row.remoteUrl !== null) {
      throw new ExecutorError(409, "has_remote", "The project has a remote repository already");
    }
    const workspace = await this.executor.linkRemote(projectId, remote);
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({
        remoteUrl: remote.url,
        ...this.sealed(projectId, remote.url, remote.token),
        fetchedAt: new Date(),
      })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(updated, workspace);
  }

  /** Replaces the token, once a fetch with it went through: a wrong token is never kept. */
  async replaceToken(projectId: string, token: string) {
    const row = this.withRemote(await this.existing(projectId));
    const workspace = await this.executor.fetch(projectId, token);
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({ ...this.sealed(projectId, row.remoteUrl, token), fetchedAt: new Date() })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(updated, workspace);
  }

  /** The token of the remote, to push a branch: none without a remote. */
  async remoteToken(projectId: string) {
    const row = await this.row(projectId);
    return row ? this.token(row) : undefined;
  }

  /** Takes the branches of the remote as they are. */
  async fetch(projectId: string) {
    const row = this.withRemote(await this.existing(projectId));
    const workspace = await this.executor.fetch(projectId, this.token(row));
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({ fetchedAt: new Date() })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(updated, workspace);
  }

  /** Commits changes on a branch, and pushes them with the token kept. */
  async commit(projectId: string, input: ExecutorCommit) {
    const row = await this.existing(projectId);
    return this.executor.commit(projectId, { ...input, token: this.token(row) });
  }

  async createBranch(projectId: string, body: z.output<typeof newBranchSchema>) {
    const row = await this.existing(projectId);
    return this.executor.createBranch(projectId, { ...body, token: this.token(row) });
  }

  async tree(projectId: string, branch: string, path: string) {
    await this.existing(projectId);
    return this.executor.tree(projectId, branch, path);
  }

  async file(projectId: string, branch: string, path: string) {
    await this.existing(projectId);
    return this.executor.file(projectId, branch, path);
  }

  /**
   * Deletes the workspace of a project about to be deleted: first, so that an executor that does
   * not answer keeps the project, and the code it alone may hold.
   */
  async forget(projectId: string) {
    if (!(await this.row(projectId))) return;
    try {
      await this.executor.deleteWorkspace(projectId);
    } catch (error) {
      if (!(error instanceof ExecutorError && error.problem === "not_found")) throw error;
    }
  }
}
