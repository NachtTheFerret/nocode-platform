import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Db, environmentsTable } from "@repo/db";
import { and, eq } from "drizzle-orm";

import { DB } from "#src/database";
import { bestEffort, inBackground } from "#src/projects/background";
import { DevService } from "#src/projects/dev.service";
import { ExecutorClient, ExecutorError } from "#src/projects/executor-client";
import { RepositoryService } from "#src/projects/repository.service";

/**
 * What drizzle-kit reads to write the migrations of a project, laid out as the generator writes
 * it: its schema, the file of each table, and those of the engine, which an update of the tool's
 * code may change.
 */
const SCHEMA_FILES = /^packages\/(?:db\/src\/(?:schema\.ts$|tables\/)|workflow\/src\/tables\/)/;

/**
 * What pnpm resolves the packages of a project from, and what it resolved: a person who settles a
 * conflict in the lockfile by hand may leave it behind its manifests too.
 */
const PACKAGE_FILES = /(?:^|\/)package\.json$|^pnpm-(?:workspace|lock)\.yaml$/;

/** What every commit of the tool on a branch is held to, and what follows it. */
@Injectable()
export class BranchCommits {
  private readonly logger = new Logger(BranchCommits.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(DevService) private readonly dev: DevService,
  ) {}

  /** A protected environment's branch is read only in the tool: no draft, no merge, no commit. */
  async refuseProtected(projectId: string, branch: string) {
    const [environment] = await this.db
      .select({ name: environmentsTable.name })
      .from(environmentsTable)
      .where(
        and(
          eq(environmentsTable.projectId, projectId),
          eq(environmentsTable.branch, branch),
          eq(environmentsTable.protected, true),
        ),
      )
      .limit(1);
    if (environment) {
      throw new ExecutorError(
        409,
        "branch_protected",
        `The branch ${branch} is the one of ${environment.name}, which is protected`,
      );
    }
  }

  /** A commit of the tool is on a branch: its lockfile, its migration, its checks, and Dev. */
  async follow(
    projectId: string,
    { branch, commit, paths }: { branch: string; commit: string; paths: string[] },
  ) {
    if (paths.some((path) => PACKAGE_FILES.test(path))) {
      // First: the install of each job after it, the migration's included, refuses a lockfile that
      // lacks what a manifest asks (test of 2026-12-15, L13 and L14).
      await bestEffort(this.logger, `Lockfile of ${projectId} on ${branch} not started`, () =>
        this.repositories.startLockfile(
          projectId,
          branch,
          `chore: versions des paquets (${commit.slice(0, 7)})`,
        ),
      );
    }
    if (paths.some((path) => SCHEMA_FILES.test(path))) {
      // Its tables changed: their migration is written and committed by the tool, as the board
      // V3-nouvel-element said. Asked first, and awaited (the executor answers at once with the
      // job queued), it runs before the checks and Dev, which the executor runs one after the
      // other: they read the branch with it. A failure to start it takes nothing from the commit.
      await bestEffort(this.logger, `Migrations of ${projectId} on ${branch} not started`, () =>
        this.repositories.startMigrations(
          projectId,
          branch,
          `chore: migration de la base (${commit.slice(0, 7)})`,
        ),
      );
    }
    // The CI of the tool (ADR 0019): the commit is checked in the background; a failure to
    // start it takes nothing from the commit.
    inBackground(this.logger, `Checks of ${projectId} on ${branch} not started`, () =>
      this.executor.startChecks(projectId, branch),
    );
    // Dev deploys each commit on its branch (ADR 0020), in the background as well.
    this.dev.inBackground(projectId, () => this.dev.redeploy(projectId, { branch }));
  }
}
