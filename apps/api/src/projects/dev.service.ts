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
import { type DevState, servesAdmin } from "@repo/schemas";
import { and, asc, eq, isNull, TransactionRollbackError } from "drizzle-orm";

import { DB } from "#src/database";
import { type ApiEnv, ENV } from "#src/env";
import { readFolder } from "#src/projects/application-folders";
import { bestEffort, inBackground } from "#src/projects/background";
import { type EnvironmentKey, environmentKey, sealedKey } from "#src/projects/environment-key";
import {
  ExecutorClient,
  ExecutorError,
  type ExecutorWorkspace,
} from "#src/projects/executor-client";
import { KeyVault } from "#src/projects/key-vault";
import { OneAtATime } from "#src/projects/one-at-a-time";
import { RepositoryService } from "#src/projects/repository.service";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The branch of Dev when its environment names none (ADR 0020). */
export const DEV_BRANCH = "dev";

/** An environment that Dev may be: its id, its project, its branch. */
type DevEnvironment = { id: string; projectId: string; branch: string | null };

/** What a deploy of Dev asks of the executor: each API, and the key they share. */
interface DevPlan {
  environment: DevEnvironment;
  apis: { id: string; slug: string }[];
  key: string;
  keySetAt: Date;
}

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
  /** One deploy at a time per project: the key the executor has is the one written last. */
  private readonly deploys = new OneAtATime();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KeyVault) private readonly vault: KeyVault,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ENV) env: ApiEnv,
  ) {
    this.host = new URL(env.EXECUTOR_URL).hostname;
  }

  /** The row of the project, locked until the end of `tx`: whether it is there still. */
  private async lockProject(tx: Tx, projectId: string) {
    const locked = await tx
      .select({ id: projectsTable.id })
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId))
      .for("update");
    return locked.length > 0;
  }

  /** What the deploy of an environment asks: refused when the project has no repository. */
  private async plan(tx: Tx, environment: DevEnvironment): Promise<DevPlan> {
    const { projectId } = environment;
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
    // The key its APIs share (ADR 0022): the one kept, or a new one. A key that no longer opens
    // (another ENVIRONMENT_KEYS_SECRET) is replaced: Dev takes the new one at this deploy.
    let kept: EnvironmentKey | null;
    try {
      kept = await environmentKey(tx, this.vault, environment.id);
    } catch {
      kept = null;
    }
    return {
      environment,
      apis,
      key: kept?.key ?? randomBytes(32).toString("hex"),
      keySetAt: kept?.setAt ?? new Date(),
    };
  }

  /**
   * The APIs of a plan its branch has. Those of the default branch are of the project too: one
   * deleted on the branch of Dev, until that is merged, or one not brought there yet. Asked to
   * build one it does not find, turbo builds none, and every deploy failed. As they were asked when
   * the branch cannot be read: the deploy says why.
   */
  private async onItsBranch({ environment: { projectId, branch }, apis }: DevPlan) {
    try {
      const { branches, defaultBranch } = await this.executor.describeWorkspace(projectId);
      // The executor makes the branch of Dev from the default one when it is not there.
      const read = [branch ?? DEV_BRANCH, defaultBranch].find((name) =>
        branches.some((known) => known.name === name),
      );
      if (read === undefined) return apis;
      const there = await Promise.all(
        apis.map(async ({ slug }) => {
          try {
            const file = await this.executor.file(projectId, read, `apps/${slug}/package.json`);
            const folder = readFolder(slug, file.content ?? "");
            return "type" in folder && servesAdmin(folder);
          } catch (error) {
            if (error instanceof ExecutorError && error.problem === "not_found") return false;
            throw error;
          }
        }),
      );
      return apis.filter((_, at) => there[at]);
    } catch (error) {
      if (error instanceof ExecutorError) return apis;
      throw error;
    }
  }

  /**
   * Deploys Dev, then writes where its APIs answer, with what `change` writes of its environment:
   * a refusal (no bases for Dev, the executor down) leaves nothing written. No transaction is open
   * while the executor answers, which may take minutes: it would hold a connection to the
   * database, of which there are ten, and the row of the project. A branch the repository lacks is
   * made by the executor from its default branch, as `dev` in a new project: in the deploy job,
   * after the jobs before it, the first migration of the starter monorepo included.
   */
  private async deploy(
    asked: DevPlan,
    {
      change,
      anyway = false,
    }: { change?: (tx: Tx) => Promise<unknown>; anyway?: boolean | undefined } = {},
  ) {
    const plan = { ...asked, apis: await this.onItsBranch(asked) };
    const { projectId } = plan.environment;
    const { apps, job } = await this.executor.deployDev(projectId, {
      branch: plan.environment.branch ?? DEV_BRANCH,
      apps: plan.apis.map((app) => ({ id: app.slug, adminKey: plan.key })),
      token: await this.repositories.remoteToken(projectId),
      anyway,
    });
    try {
      await this.db.transaction(async (tx) => {
        if (!(await this.lockProject(tx, projectId))) {
          throw new NotFoundException("No such project");
        }
        await change?.(tx);
        await this.write(tx, plan, new Map(apps.map((app) => [app.id, app.port])));
      });
    } catch (error) {
      // The executor runs what is not written: it is asked again for what is.
      this.inBackground(projectId, () => this.redeploy(projectId));
      throw error;
    }
    return job;
  }

  /** Writes the address of each API of Dev, and the key they share, sealed for them. */
  private async write(tx: Tx, plan: DevPlan, ports: Map<string, number>) {
    const { environment, key, keySetAt } = plan;
    const { projectId } = environment;
    // One whose folder left meanwhile, then deleted, has no address: the deploy that its leaving
    // asks for comes next.
    const there = new Set(
      (
        await tx
          .select({ id: applicationsTable.id })
          .from(applicationsTable)
          .where(eq(applicationsTable.projectId, projectId))
      ).map((row) => row.id),
    );
    const apis = plan.apis.filter((app) => there.has(app.id));
    const existing = new Map(
      (
        await tx
          .select()
          .from(deploymentsTable)
          .where(eq(deploymentsTable.environmentId, environment.id))
      ).map((row) => [row.applicationId, row]),
    );
    const urls: string[] = [];
    for (const app of apis) {
      const row = existing.get(app.id);
      const id = row?.id ?? randomUUIDv7();
      const url = `http://${this.host}:${ports.get(app.slug)}`;
      urls.push(url);
      // Its addresses are the tool's own: the key goes to the new ones without being asked.
      const values = { url };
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
    await tx
      .update(environmentsTable)
      .set(sealedKey(this.vault, environment.id, key, urls, keySetAt))
      .where(eq(environmentsTable.id, environment.id));
  }

  /**
   * Deploys the Dev of a project with what `change` writes of its environment, which it gives:
   * a new branch. Written once the executor took it, and never when it did not.
   */
  async deployChanged(projectId: string, change: (tx: Tx) => Promise<DevEnvironment>) {
    return this.deploys.run(projectId, async () => {
      // Tried, then taken back: what the database refuses (a name taken) deploys nothing.
      const tried: { plan?: DevPlan } = {};
      try {
        await this.db.transaction(async (tx) => {
          await this.lockProject(tx, projectId);
          tried.plan = await this.plan(tx, await change(tx));
          tx.rollback();
        });
      } catch (error) {
        if (!(error instanceof TransactionRollbackError)) throw error;
      }
      return this.deploy(tried.plan!, { change });
    });
  }

  /**
   * Deploys the Dev of a project again, when it has one: after a commit on its branch (when
   * `branch` is given), or after its applications changed.
   */
  async redeploy(
    projectId: string,
    { branch, anyway }: { branch?: string; anyway?: boolean } = {},
  ) {
    return this.deploys.run(projectId, async () => {
      const plan = await this.db.transaction(async (tx) => {
        // Locked: an environment being saved gives the branch it is saved with.
        await this.lockProject(tx, projectId);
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
        return this.plan(tx, environment);
      });
      return plan && this.deploy(plan, { anyway });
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

  /** The branch Dev runs; undefined in a project that has no Dev. */
  async branchOf(projectId: string) {
    const [environment] = await this.db
      .select({ branch: environmentsTable.branch })
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.projectId, projectId), eq(environmentsTable.deployedByTool, true)),
      );
    return environment && (environment.branch ?? DEV_BRANCH);
  }

  /**
   * After a fetch: Dev deploys again when its branch now points elsewhere than the commit it
   * runs. Nothing is said to the user when it fails: the fetch went through.
   */
  async afterFetch(projectId: string, workspace: Pick<ExecutorWorkspace, "branches">) {
    const branch = await this.branchOf(projectId);
    if (branch === undefined) return;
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
   * Not those its branch does not have: it runs none of them.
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
      applications: applications
        .filter((application) => dev === null || running.has(application.slug))
        .map((application) => {
          const app = running.get(application.slug);
          return {
            applicationId: application.id,
            name: application.name,
            slug: application.slug,
            status: app?.status ?? "stopped",
            restarts: app?.restarts ?? 0,
            ...(app?.stoppedFor !== undefined && { stoppedFor: app.stoppedFor }),
            startedAt: app?.startedAt ?? null,
            output: app?.output ?? "",
          };
        }),
    };
  }

  /**
   * « Redéployer »: Dev deployed again from the head of its branch, its job to follow. Held as a
   * commit is when the migration of the branch could not be written: whoever was told so may have
   * no other way to bring a fix to Dev, and asks for it `anyway`, « Déployer quand même ».
   */
  async deployNow(projectId: string, environmentId: string, { anyway }: { anyway: boolean }) {
    await this.devEnvironment(projectId, environmentId);
    const job = await this.redeploy(projectId, { anyway });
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
