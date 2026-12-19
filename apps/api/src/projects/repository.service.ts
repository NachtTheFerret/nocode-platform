import { existsSync } from "node:fs";
import { join } from "node:path";

import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  applicationsTable,
  type Db,
  environmentsTable,
  projectsTable,
  repositoriesTable,
} from "@repo/db";
import {
  applicationFiles,
  DefinitionError,
  guestApplicationFiles,
  formatOptionsOf,
  projectName,
  starterFiles,
  toolFiles,
} from "@repo/generator";
import type {
  CommitConvention,
  createRepositorySchema,
  formatFileSchema,
  MigrationHint,
  deleteBranchSchema,
  NewApplicationKind,
  newBranchSchema,
  Repository,
  RepositoryHost,
  repositoryHostChoiceSchema,
  remoteSchema,
} from "@repo/schemas";
import { FAILED_DEPENDENCY, FIXED_ENVIRONMENTS, REPOSITORY_HOSTS } from "@repo/schemas";
import { and, asc, eq, ne } from "drizzle-orm";
import type { FormatConfig } from "oxfmt";
import type { z } from "zod";

import { DB } from "#src/database";
import { isForeignKeyViolation, isUniqueViolation } from "#src/postgres-errors";
import { bestEffort, messageOf } from "#src/projects/background";
import {
  ExecutorClient,
  type ExecutorCommit,
  ExecutorError,
  type ExecutorMergeInput,
  type ExecutorResolution,
  type ExecutorToolCodeUpdate,
  type ExecutorWorkspace,
} from "#src/projects/executor-client";
import { Formatter } from "#src/projects/formatter";
import { KeyVault, repositoryBinding } from "#src/projects/key-vault";
import { OneAtATime } from "#src/projects/one-at-a-time";
import { HostClient, recognizeHost } from "#src/projects/repository-hosts";

/**
 * The base of the generator, which the bundled API ships next to itself (rspack.config.ts). From
 * the sources, as in the tests, the generator finds its own.
 */
const BUNDLED_BASE = join(import.meta.dirname, "generator-base");

/** The branch Production follows as the project is made, before its repository says its own. */
const PRODUCTION_BRANCH = FIXED_ENVIRONMENTS.find(
  (environment) => environment.slug === "production",
)!.branch;

/** Who commits what the platform writes itself, such as the monorepo a project starts from. */
export const PLATFORM_AUTHOR = { name: "No-code tool", email: "nocode@localhost" };
export const STARTER_MESSAGE = "chore: starter monorepo";
const MIGRATION_MESSAGE = "chore: first database migration";

type Row = typeof repositoriesTable.$inferSelect;

/** What a row keeps, read back; a pattern lost meanwhile reads as no convention. */
const conventionOf = (row: Row): CommitConvention =>
  row.commitConvention === "conventional"
    ? { kind: "conventional" }
    : row.commitConvention === "pattern" && row.commitPattern !== null
      ? { kind: "pattern", pattern: row.commitPattern }
      : { kind: "none" };

/** The host a row keeps, read back; one this version does not know reads as not recognized. */
const hostOf = (row: Row) =>
  (REPOSITORY_HOSTS as readonly string[]).includes(row.host ?? "")
    ? { kind: row.host as RepositoryHost, chosen: row.hostChosen }
    : null;

/**
 * The repository of each project: the executor holds it, the platform keeps its address and its
 * token, sealed. Every action goes through the executor's closed list; the token goes with the
 * one request that needs it.
 */
@Injectable()
export class RepositoryService {
  private readonly logger = new Logger(RepositoryService.name);
  private readonly base = existsSync(BUNDLED_BASE) ? BUNDLED_BASE : undefined;
  /** One creation at a time per project, from its check of the row to its insert. */
  private readonly creations = new OneAtATime();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KeyVault) private readonly vault: KeyVault,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(Formatter) private readonly formatter: Formatter,
    @Inject(HostClient) private readonly hosts: HostClient,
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
        FAILED_DEPENDENCY,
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
    if (!row) {
      return {
        createdAt: null,
        remote: null,
        fetchedAt: null,
        commitConvention: { kind: "none" },
        workspace: null,
      };
    }
    return {
      createdAt: row.createdAt.toISOString(),
      remote:
        row.remoteUrl === null
          ? null
          : {
              url: row.remoteUrl,
              tokenHint: row.tokenHint,
              tokenSetAt: row.tokenSetAt?.toISOString() ?? null,
              host: hostOf(row),
            },
      fetchedAt: row.fetchedAt?.toISOString() ?? null,
      commitConvention: conventionOf(row),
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
   * The files of a new application of the type `api` (F-application-nouvelle), in its folder
   * `apps/<id>`, from the model of its kind. A NestJS one runs its tests after those of `others`,
   * the applications its branch has, as they share the database of the tests; a guest's model is
   * its folder as it is (ADR 0032).
   */
  async applicationFiles(
    projectId: string,
    app: { id: string; port: number; kind: NewApplicationKind },
    others: readonly string[],
  ) {
    try {
      // As the starter names the monorepo: the project's name, or its identifier when that gives none.
      const project = await this.project(projectId);
      const title = projectName(project.name) === "" ? project.slug : project.name;
      if (app.kind !== "nestjs") {
        return guestApplicationFiles(title, app.kind, app, { base: this.base });
      }
      return await applicationFiles(title, app, others, { base: this.base });
    } catch (error) {
      if (error instanceof DefinitionError) {
        throw new ExecutorError(400, "invalid", error.message);
      }
      throw error;
    }
  }

  /** What the tool writes today for a monorepo it named `title`, with these applications (K2). */
  toolFiles(title: string, apps: readonly { id: string; port: number }[]) {
    return toolFiles(title, apps, { base: this.base });
  }

  /**
   * Gives a project its repository: a new monorepo, committed on `defaultBranch` and pushed to an
   * empty remote if one is given, or a remote as it is. A failure leaves no workspace behind; a
   * second request meanwhile waits, then finds the repository made (409).
   */
  create(projectId: string, body: z.output<typeof createRepositorySchema>) {
    return this.creations.run(projectId, () => this.make(projectId, body));
  }

  private async make(projectId: string, body: z.output<typeof createRepositorySchema>) {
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
      const row = await this.db.transaction(async (tx) => {
        const [made] = await tx
          .insert(repositoriesTable)
          .values({
            projectId,
            remoteUrl: url,
            ...(url === null ? {} : this.sealed(projectId, url, body.remote?.token)),
            fetchedAt: url === null ? null : new Date(),
          })
          .returning();
        // Production follows the main branch the repository starts on, the one typed or the
        // remote's own, not `main` whatever it is (J7). A branch set in its form before stays.
        // Not a remote's own that another environment follows, such as `dev`: protected,
        // Production would make the branch of the work read only (L7).
        const others = await tx
          .select({ branch: environmentsTable.branch })
          .from(environmentsTable)
          .where(
            and(
              eq(environmentsTable.projectId, projectId),
              ne(environmentsTable.slug, "production"),
            ),
          );
        if (!others.some((other) => other.branch === workspace.defaultBranch)) {
          await tx
            .update(environmentsTable)
            .set({ branch: workspace.defaultBranch })
            .where(
              and(
                eq(environmentsTable.projectId, projectId),
                eq(environmentsTable.slug, "production"),
                eq(environmentsTable.branch, PRODUCTION_BRANCH),
              ),
            );
        }
        return made!;
      });
      if (body.start === "empty") {
        // The first migration of its tables, as pnpm bootstrap writes it on a developer's
        // machine: the executor writes it with the project's own drizzle-kit, and commits it
        // after the starter, in the background. Dev needs it to build. Answered once the job
        // is started, not done: the page that made the project follows its install at once.
        await bestEffort(this.logger, `First migration of ${projectId} not started`, () =>
          this.executor.startMigrations(projectId, {
            branch: body.defaultBranch,
            name: "init",
            message: MIGRATION_MESSAGE,
            author: PLATFORM_AUTHOR,
            token: body.remote?.token,
          }),
        );
      }
      return this.view(await this.recognizeQuietly(row), workspace);
    } catch (error) {
      // Another process of the API made its repository first: the workspace is the one its row
      // names now, and stays.
      if (isUniqueViolation(error)) {
        throw new ExecutorError(409, "workspace_exists", "The project has a repository already");
      }
      await this.executor.deleteWorkspace(projectId).catch(() => undefined);
      // The project went meanwhile, and its workspace with it.
      if (isForeignKeyViolation(error)) throw new NotFoundException("No such project");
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
    return this.view(await this.recognizeQuietly(updated!), workspace);
  }

  /**
   * Replaces the token, once a fetch with it went through: a wrong token is never kept. A host
   * not chosen by hand is recognized again: GitLab tells what it is to a token only.
   */
  async replaceToken(projectId: string, token: string) {
    const row = this.withRemote(await this.existing(projectId));
    const workspace = await this.executor.fetch(projectId, token);
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({ ...this.sealed(projectId, row.remoteUrl, token), fetchedAt: new Date() })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(
      updated!.hostChosen ? updated : await this.recognizeQuietly(updated!),
      workspace,
    );
  }

  /**
   * What serves the remote (ADR 0029), recognized and kept. Unless asked from the settings, a
   * host chosen by hand meanwhile stays: a choice is not replaced by a recognition it did not ask.
   */
  private async recognize(row: Row, overChoice = false) {
    const remote = this.withRemote(row);
    const host = await recognizeHost(this.hosts, remote.remoteUrl, this.token(remote));
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({ host, hostChosen: false })
      .where(
        and(
          eq(repositoriesTable.projectId, row.projectId),
          eq(repositoriesTable.remoteUrl, remote.remoteUrl),
          ...(overChoice ? [] : [eq(repositoriesTable.hostChosen, false)]),
        ),
      )
      .returning();
    return updated ?? (await this.existing(row.projectId));
  }

  /**
   * The host recognized as a remote is linked: a host that cannot be asked takes nothing from
   * the link, and stays not recognized until it is asked again from the settings.
   */
  private async recognizeQuietly(row: Row) {
    if (row.remoteUrl === null) return row;
    try {
      return await this.recognize(row);
    } catch (error) {
      this.logger.warn(`Host of ${row.projectId} not recognized: ${messageOf(error)}`);
      return row;
    }
  }

  /**
   * What serves the remote of a project, null without one: recognized first when it is not yet,
   * 424 `remote_unreachable` when it cannot be asked.
   */
  async hostOf(projectId: string): Promise<RepositoryHost | null> {
    const row = await this.existing(projectId);
    if (row.remoteUrl === null) return null;
    const known = hostOf(row);
    if (known) return known.kind;
    // Kept by the recognition, or chosen meanwhile: either way, the row has one now.
    return hostOf(await this.recognize(row))!.kind;
  }

  /** The address of the remote and its token, for the calls to its host (ADR 0029). */
  async remoteAccess(projectId: string) {
    const row = this.withRemote(await this.existing(projectId));
    return { remoteUrl: row.remoteUrl, token: this.token(row) };
  }

  /** Merges a branch into another (ADR 0029), and pushes the target with the token kept. */
  async mergeBranches(projectId: string, input: ExecutorMergeInput) {
    const row = await this.existing(projectId);
    return this.executor.mergeBranches(projectId, { ...input, token: this.token(row) });
  }

  /** Settles the conflicts of a merge on its source (K27), and pushes it with the token kept. */
  async resolveConflicts(projectId: string, input: ExecutorResolution) {
    const row = await this.existing(projectId);
    return this.executor.resolveConflicts(projectId, { ...input, token: this.token(row) });
  }

  /** Makes the branch of an update of the tool's code (K2), and pushes it with the token kept. */
  async updateToolCode(projectId: string, input: ExecutorToolCodeUpdate) {
    const row = await this.existing(projectId);
    return this.executor.updateToolCode(projectId, { ...input, token: this.token(row) });
  }

  /** The host of the remote chosen by hand, or recognized again (`auto`). */
  async setHost(projectId: string, choice: z.output<typeof repositoryHostChoiceSchema>) {
    const row = this.withRemote(await this.existing(projectId));
    let updated: Row;
    if (choice.host === "auto") {
      // A host that cannot be asked leaves the one there, chosen or not: 424.
      updated = await this.recognize(row, true);
    } else {
      [updated] = (await this.db
        .update(repositoriesTable)
        .set({ host: choice.host, hostChosen: true })
        .where(eq(repositoriesTable.projectId, projectId))
        .returning()) as [Row];
    }
    return this.view(updated, await this.workspaceOf(projectId));
  }

  /** The convention the titles of its commits follow from now on (ADR 0020). */
  async setCommitConvention(projectId: string, convention: CommitConvention) {
    await this.existing(projectId);
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({
        commitConvention: convention.kind === "none" ? null : convention.kind,
        commitPattern: convention.kind === "pattern" ? convention.pattern : null,
      })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(updated, await this.workspaceOf(projectId));
  }

  /** The convention the titles of the commits of a project follow; none without a repository. */
  async commitConvention(projectId: string): Promise<CommitConvention> {
    const row = await this.row(projectId);
    return row ? conventionOf(row) : { kind: "none" };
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

  /**
   * Writes the migrations of a branch with the project's own drizzle-kit, and commits them by the
   * tool, in the background: after a commit that changed its tables. drizzle-kit asks nothing
   * there: a change it cannot tell a rename from (a column gone, another come) fails the job, which
   * holds what it asked; the answers given, it runs again.
   */
  async startMigrations(
    projectId: string,
    branch: string,
    message: string,
    {
      hints = [],
      repair,
      remove,
    }: {
      hints?: MigrationHint[];
      repair?: { message: string };
      remove?: { message: string; migrations: string[] };
    } = {},
  ) {
    const row = await this.existing(projectId);
    return this.executor.startMigrations(projectId, {
      branch,
      message,
      author: PLATFORM_AUTHOR,
      token: this.token(row),
      ...(hints.length > 0 ? { hints } : {}),
      ...(repair ? { repair } : {}),
      ...(remove ? { remove } : {}),
    });
  }

  /**
   * Writes the lockfile of a branch from its manifests, and commits it by the tool, in the
   * background: every install of the executor refuses a branch whose lockfile is behind.
   */
  async startLockfile(projectId: string, branch: string, message: string) {
    const row = await this.existing(projectId);
    return this.executor.startLockfile(projectId, {
      branch,
      message,
      author: PLATFORM_AUTHOR,
      token: this.token(row),
    });
  }

  async createBranch(projectId: string, body: z.output<typeof newBranchSchema>) {
    const row = await this.existing(projectId);
    return this.executor.createBranch(projectId, { ...body, token: this.token(row) });
  }

  /** Deletes a branch (K32), on the remote with the token kept. */
  async deleteBranch(projectId: string, body: z.output<typeof deleteBranchSchema>) {
    const row = await this.existing(projectId);
    return this.executor.deleteBranch(projectId, { ...body, token: this.token(row) });
  }

  async tree(projectId: string, branch: string, path: string) {
    await this.existing(projectId);
    return this.executor.tree(projectId, branch, path);
  }

  async fileList(projectId: string, branch: string) {
    await this.existing(projectId);
    return this.executor.fileList(projectId, branch);
  }

  async file(projectId: string, branch: string, path: string, commit?: string) {
    await this.existing(projectId);
    return this.executor.file(projectId, branch, path, commit);
  }

  /** The bytes of a file of a branch, and its blob: an image to show, a file to download. */
  async raw(projectId: string, branch: string, path: string) {
    await this.existing(projectId);
    const raw = await this.executor.raw(projectId, branch, path);
    return { path: raw.path, sha: raw.sha, bytes: Buffer.from(raw.content, "base64") };
  }

  /**
   * The committed files of a branch as a zip, and its name: the project and the branch, whose
   * slashes would be folders in the name of a file. Its files are in a folder of that name.
   */
  async archive(projectId: string, branch: string) {
    const project = await this.project(projectId);
    await this.existing(projectId);
    const name = `${project.slug}-${branch.replaceAll("/", "-")}`;
    const archive = await this.executor.archive(projectId, branch, name);
    return { name, bytes: Buffer.from(archive.content, "base64") };
  }

  async index(projectId: string, branch: string) {
    await this.existing(projectId);
    return this.executor.index(projectId, branch);
  }

  async versionHistory(projectId: string, branch: string, slug: string) {
    await this.existing(projectId);
    return this.executor.versionHistory(projectId, branch, slug);
  }

  async versionSource(projectId: string, branch: string, slug: string, version: number) {
    await this.existing(projectId);
    return this.executor.versionSource(projectId, branch, slug, version);
  }

  /**
   * A file of the editor as the project's formatter leaves it (ADR 0019): oxfmt, the version the
   * generated projects have, with the `.oxfmtrc.json` of the branch; its defaults without one.
   * oxfmt runs in a process apart (`Formatter`), which code nested too deep for it stops.
   */
  async format(projectId: string, body: z.output<typeof formatFileSchema>) {
    await this.existing(projectId);
    const options = await this.formatOptions(projectId, body.branch);
    let { code, errors } = await this.formatter.format(body.path, body.content, options);
    if (errors[0]?.startsWith("Failed to parse configuration")) {
      // Settings the formatter refuses: its own, as for settings that are not JSON.
      ({ code, errors } = await this.formatter.format(body.path, body.content, {}));
    }
    const [first] = errors;
    if (first) {
      throw new ExecutorError(
        400,
        "unformatted",
        `The code cannot be formatted: ${first}`,
        undefined,
        first,
      );
    }
    return { content: code };
  }

  /** The settings of the formatter on a branch, those that say how to write a file. */
  private async formatOptions(projectId: string, branch: string): Promise<FormatConfig> {
    let text: string | null;
    try {
      text = (await this.executor.file(projectId, branch, ".oxfmtrc.json")).content;
    } catch (error) {
      if (error instanceof ExecutorError && error.problem === "not_found") return {};
      throw error;
    }
    try {
      return formatOptionsOf(text ?? undefined);
    } catch {
      // Settings that do not read: the formatter's own, rather than no formatting at all.
      return {};
    }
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
