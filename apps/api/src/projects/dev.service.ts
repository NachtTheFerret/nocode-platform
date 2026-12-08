import { randomBytes, randomUUIDv7 } from "node:crypto";

import { ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  applicationsTable,
  type Db,
  deploymentsTable,
  environmentsTable,
  projectsTable,
  repositoriesTable,
} from "@repo/db";
import type { DevState } from "@repo/schemas";
import { and, asc, eq, isNull } from "drizzle-orm";

import { DB } from "#src/database";
import { type ApiEnv, ENV } from "#src/env";
import { bestEffort, inBackground } from "#src/projects/background";
import {
  ExecutorClient,
  ExecutorError,
  type ExecutorWorkspace,
} from "#src/projects/executor-client";
import { KeyVault } from "#src/projects/key-vault";
import { RepositoryService } from "#src/projects/repository.service";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The branch of Dev when its environment names none (ADR 0020). */
export const DEV_BRANCH = "dev";

/** An environment that Dev may be: its id, its project, its branch. */
type DevEnvironment = { id: string; projectId: string; branch: string | null };

/**
 * Dev (ADR 0020, 0021): the environment the executor deploys at each commit on its branch. The
 * tool gives each API of the project its key, and takes the address where the executor runs it;
 * the user enters neither.
 */
@Injectable()
export class DevService {
  private readonly logger = new Logger(DevService.name);
  /** Where the applications of Dev listen: on the machine of the executor. */
  private readonly host: string;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KeyVault) private readonly vault: KeyVault,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ENV) env: ApiEnv,
  ) {
    this.host = new URL(env.EXECUTOR_URL).hostname;
  }

  /**
   * Deploys Dev, in the transaction that writes its environment: a refusal (no repository, no
   * bases for Dev, the executor down) leaves nothing written. A branch the repository lacks is
   * made by the executor from its default branch, as `dev` in a new project: in the deploy job,
   * after the jobs before it, the first migration of the starter monorepo included.
   */
  async deploy(tx: Tx, environment: DevEnvironment) {
    const { projectId } = environment;
    const branch = environment.branch ?? DEV_BRANCH;
    const [repository] = await tx
      .select({ projectId: repositoriesTable.projectId })
      .from(repositoriesTable)
      .where(eq(repositoriesTable.projectId, projectId));
    if (!repository) {
      throw new ConflictException(
        "Dev needs the repository of the project: give it its code first",
      );
    }
    const apis = await tx
      .select({ id: applicationsTable.id, slug: applicationsTable.slug })
      .from(applicationsTable)
      .where(
        and(
          eq(applicationsTable.projectId, projectId),
          eq(applicationsTable.type, "api"),
          isNull(applicationsTable.missingSince),
        ),
      )
      .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id));
    const existing = new Map(
      (
        await tx
          .select()
          .from(deploymentsTable)
          .where(eq(deploymentsTable.environmentId, environment.id))
      ).map((row) => [row.applicationId, row]),
    );
    // The key of each API: the one it has, or a new one. A key that no longer opens (another
    // ENVIRONMENT_KEYS_SECRET) is replaced: Dev takes the new one at this deploy.
    const keys = new Map<string, { key: string; kept: boolean }>();
    for (const app of apis) {
      const row = existing.get(app.id);
      let key: string | undefined;
      if (row?.adminKey) {
        try {
          key = this.vault.open(row.adminKey, { deploymentId: row.id, url: row.url });
        } catch {
          key = undefined;
        }
      }
      keys.set(app.id, { key: key ?? randomBytes(32).toString("hex"), kept: key !== undefined });
    }
    const { apps, job } = await this.executor.deployDev(projectId, {
      branch,
      apps: apis.map((app) => ({ id: app.slug, adminKey: keys.get(app.id)!.key })),
      token: await this.repositories.remoteToken(projectId),
    });
    const ports = new Map(apps.map((app) => [app.id, app.port]));
    for (const app of apis) {
      const row = existing.get(app.id);
      const id = row?.id ?? randomUUIDv7();
      const url = `http://${this.host}:${ports.get(app.slug)}`;
      const { key, kept } = keys.get(app.id)!;
      const values = {
        url,
        adminKey: this.vault.seal(key, { deploymentId: id, url }),
        keySetAt: kept && row?.keySetAt ? row.keySetAt : new Date(),
      };
      if (row) {
        await tx.update(deploymentsTable).set(values).where(eq(deploymentsTable.id, row.id));
      } else {
        await tx.insert(deploymentsTable).values({
          id,
          projectId,
          environmentId: environment.id,
          applicationId: app.id,
          ...values,
        });
      }
    }
    // A web app is not deployed by Dev yet (« À venir »).
    for (const [applicationId, row] of existing) {
      if (!apis.some((app) => app.id === applicationId)) {
        await tx.delete(deploymentsTable).where(eq(deploymentsTable.id, row.id));
      }
    }
    return job;
  }

  /**
   * Deploys the Dev of a project again, when it has one: after a commit on its branch (when
   * `branch` is given), or after its applications changed. Its environment is locked meanwhile.
   */
  async redeploy(projectId: string, { branch }: { branch?: string } = {}) {
    return this.db.transaction(async (tx) => {
      await tx
        .select({ id: projectsTable.id })
        .from(projectsTable)
        .where(eq(projectsTable.id, projectId))
        .for("update");
      const [environment] = await tx
        .select({
          id: environmentsTable.id,
          projectId: environmentsTable.projectId,
          branch: environmentsTable.branch,
        })
        .from(environmentsTable)
        .where(
          and(
            eq(environmentsTable.projectId, projectId),
            eq(environmentsTable.deployedByTool, true),
          ),
        );
      if (!environment) return undefined;
      if (branch !== undefined && (environment.branch ?? DEV_BRANCH) !== branch) return undefined;
      return this.deploy(tx, environment);
    });
  }

  /**
   * Dev came with its project and waited for its code: once the repository is made, its deploy
   * starts, its job after the first migration of the starter. Awaited until the job is queued,
   * as that migration is; a failure takes nothing from the repository made, « Redéployer » tries
   * again.
   */
  async afterRepository(projectId: string) {
    await bestEffort(this.logger, `Dev of ${projectId} not deployed`, () =>
      this.redeploy(projectId),
    );
  }

  /**
   * After a fetch: Dev deploys again when its branch now points elsewhere than the commit it
   * runs. Nothing is said to the user when it fails: the fetch went through.
   */
  async afterFetch(projectId: string, workspace: Pick<ExecutorWorkspace, "branches">) {
    const [environment] = await this.db
      .select({ branch: environmentsTable.branch })
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.projectId, projectId), eq(environmentsTable.deployedByTool, true)),
      );
    if (!environment) return;
    const branch = environment.branch ?? DEV_BRANCH;
    const head = workspace.branches.find((known) => known.name === branch)?.head;
    if (head === undefined) return;
    let running: string | null = null;
    try {
      running = (await this.executor.describeDev(projectId)).commit;
    } catch (error) {
      if (!(error instanceof ExecutorError && error.statusCode === 404)) throw error;
    }
    if (running !== head) await this.redeploy(projectId);
  }

  /** The environment that is Dev: 404 for one the tool does not deploy. */
  private async devEnvironment(projectId: string, environmentId: string) {
    const [environment] = await this.db
      .select({
        branch: environmentsTable.branch,
        deployedByTool: environmentsTable.deployedByTool,
      })
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.id, environmentId), eq(environmentsTable.projectId, projectId)),
      );
    if (!environment) throw new NotFoundException("No such environment in this project");
    if (!environment.deployedByTool) {
      throw new NotFoundException("The tool does not deploy this environment");
    }
    return environment;
  }

  /**
   * What Dev runs: its commit, the head of its branch, its latest deploy, and each application
   * with its state and the end of what it wrote. Before a first deploy, no commit and no state.
   */
  async state(projectId: string, environmentId: string): Promise<DevState> {
    const environment = await this.devEnvironment(projectId, environmentId);
    const [dev, workspace, jobs, applications] = await Promise.all([
      this.executor.describeDev(projectId).catch((error: unknown) => {
        if (error instanceof ExecutorError && error.statusCode === 404) return null;
        throw error;
      }),
      this.executor.describeWorkspace(projectId),
      this.executor.jobs(projectId, undefined, "dev"),
      this.db
        .select({
          id: applicationsTable.id,
          slug: applicationsTable.slug,
          name: applicationsTable.name,
        })
        .from(applicationsTable)
        .where(
          and(
            eq(applicationsTable.projectId, projectId),
            eq(applicationsTable.type, "api"),
            isNull(applicationsTable.missingSince),
          ),
        )
        .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id)),
    ]);
    const branch = dev?.branch ?? environment.branch ?? DEV_BRANCH;
    const running = new Map((dev?.apps ?? []).map((app) => [app.id, app]));
    return {
      branch,
      head: workspace.branches.find((known) => known.name === branch)?.head ?? null,
      commit: dev?.commit ?? null,
      deployedAt: dev?.deployedAt ?? null,
      job: jobs.jobs[0] ?? null,
      applications: applications.map((application) => {
        const app = running.get(application.slug);
        return {
          applicationId: application.id,
          name: application.name,
          slug: application.slug,
          status: app?.status ?? "stopped",
          restarts: app?.restarts ?? 0,
          startedAt: app?.startedAt ?? null,
          output: app?.output ?? "",
        };
      }),
    };
  }

  /** « Redéployer »: Dev deployed again from the head of its branch, its job to follow. */
  async deployNow(projectId: string, environmentId: string) {
    await this.devEnvironment(projectId, environmentId);
    const job = await this.redeploy(projectId);
    if (!job) throw new NotFoundException("The tool does not deploy this environment");
    return job;
  }

  /** Stops the Dev of a project, and removes its database: a Dev already gone is no error. */
  async remove(projectId: string) {
    try {
      await this.executor.deleteDev(projectId);
    } catch (error) {
      if (!(error instanceof ExecutorError && error.statusCode === 404)) throw error;
    }
  }

  /** A redeploy started in the background, after the change that asks for it went through. */
  inBackground(projectId: string, call: () => Promise<unknown>) {
    inBackground(this.logger, `Dev of ${projectId} not deployed`, call);
  }
}
