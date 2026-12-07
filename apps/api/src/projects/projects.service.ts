import { randomUUIDv7 } from "node:crypto";

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import {
  applicationsTable,
  type Db,
  deploymentsTable,
  environmentsTable,
  type FluxPosition,
  fluxLayoutsTable,
  projectsTable,
} from "@repo/db";
import type { Deployed } from "@repo/environment-reader";
import {
  type AdminApp,
  type Application,
  type ApplicationType,
  type createProjectSchema,
  type Environment,
  type environmentDeploymentsSchema,
  freeSlug,
  MAX_APPLICATIONS,
  type newApplicationSchema,
  type Project,
  type renameApplicationSchema,
  type renameProjectSchema,
  type saveEnvironmentSchema,
  slugOf,
} from "@repo/schemas";
import { and, asc, type Column, count, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import { isCheckViolation, isForeignKeyViolation, isUniqueViolation } from "#src/postgres-errors";
import { bestEffort } from "#src/projects/background";
import { DEV_BRANCH, DevService } from "#src/projects/dev.service";
import { KeyVault } from "#src/projects/key-vault";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DeploymentRow = typeof deploymentsTable.$inferSelect;

/** What a form says an environment deploys of an application. */
type DeploymentInput =
  | { deployed: true; url: string; key?: string | undefined }
  | { deployed: false };

/** The unique indexes, which drizzle-kit names: a 409 says which one refused. */
const PROJECT_SLUG = "projects_slug_index";
const ENVIRONMENT_SLUG = "environments_project_id_slug_index";
const ENVIRONMENT_NAME = "environments_project_id_name_index";
const APPLICATION_SLUG = "applications_project_id_slug_index";
const APPLICATION_NAME = "applications_project_id_name_index";
const ONE_DEV = "environments_deployed_by_tool_index";
const ONE_LOCAL = "environments_read_by_browser_index";
const DEV_OR_LOCAL = "environments_deployed_or_read_check";

/** Another request took the identifier between the read and the write: so many tries at most. */
const SLUG_TRIES = 5;

/** A kept description is written again after this long even unchanged: « lue il y a » stays true. */
const PLAN_REFRESH = "5 minutes";

/** Why an environment is not both Dev and Local, said by the form's check and the database's. */
const DEV_AND_LOCAL_APART =
  "An environment the tool deploys is not read by the browser: Dev and Local are apart";

/**
 * Tries `write` with the identifier given, or with a free one the name gives, again with another
 * if a request took it meanwhile. One that was given and is taken is a 409.
 */
async function withSlug<T>(
  index: string,
  given: string | undefined,
  base: string,
  taken: () => Promise<string[]>,
  write: (slug: string) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const slug = given ?? freeSlug(base, new Set(await taken()));
    try {
      return await write(slug);
    } catch (error) {
      if (!isUniqueViolation(error, index)) {
        throw error;
      }
      if (given !== undefined) {
        throw new ConflictException(`The identifier ${given} is taken`);
      }
      if (attempt >= SLUG_TRIES) {
        throw error;
      }
    }
  }
}

/** The 409 of a name or an identifier a unique index of the project already has. */
function conflictOf(error: unknown, what: string) {
  if (isUniqueViolation(error, ENVIRONMENT_NAME)) {
    return new ConflictException(`The project has an environment named ${what}`);
  }
  if (isUniqueViolation(error, APPLICATION_SLUG)) {
    return new ConflictException(`The project has an application whose identifier is ${what}`);
  }
  if (isUniqueViolation(error, APPLICATION_NAME)) {
    return new ConflictException(`The project has an application named ${what}`);
  }
  if (isUniqueViolation(error, ONE_DEV)) {
    return new ConflictException("The project has an environment that the tool deploys already");
  }
  if (isUniqueViolation(error, ONE_LOCAL)) {
    return new ConflictException("The project has an environment that the browser reads already");
  }
  if (isCheckViolation(error, DEV_OR_LOCAL)) {
    return new BadRequestException(DEV_AND_LOCAL_APART);
  }
  return undefined;
}

/**
 * Dev names no address: the tool takes those of the executor. Local names no key: the browser
 * keeps it, and the platform never calls Local (ADR 0020).
 */
function noManualDeployment(body: {
  deployedByTool?: boolean | undefined;
  readByBrowser?: boolean | undefined;
  deployments: DeploymentInput[];
}) {
  if (body.deployedByTool && body.readByBrowser) {
    throw new BadRequestException(DEV_AND_LOCAL_APART);
  }
  if (body.deployedByTool && body.deployments.some((input) => input.deployed)) {
    throw new BadRequestException(
      "An environment the tool deploys takes no address: the executor gives them",
    );
  }
  if (body.readByBrowser && body.deployments.some((input) => input.deployed && input.key)) {
    throw new BadRequestException(
      "An environment the browser reads takes no key: it stays in the browser",
    );
  }
}

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KeyVault) private readonly vault: KeyVault,
    @Inject(DevService) private readonly dev: DevService,
  ) {}

  /** The projects, with their applications and environments: all of them, or those of `ids`. */
  private async read(ids?: string[]): Promise<Project[]> {
    const of = (column: Column) => (ids === undefined ? undefined : inArray(column, ids));
    const [projects, applications, environments, deployments] = await Promise.all([
      this.db
        .select()
        .from(projectsTable)
        .where(of(projectsTable.id))
        .orderBy(asc(projectsTable.name), asc(projectsTable.id)),
      this.db
        .select()
        .from(applicationsTable)
        .where(of(applicationsTable.projectId))
        .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id)),
      this.db
        .select()
        .from(environmentsTable)
        .where(of(environmentsTable.projectId))
        .orderBy(asc(environmentsTable.createdAt), asc(environmentsTable.id)),
      // In the order the applications were declared: an environment's address is its first one's.
      this.db
        .select({
          environmentId: deploymentsTable.environmentId,
          applicationId: deploymentsTable.applicationId,
          url: deploymentsTable.url,
          keySetAt: deploymentsTable.keySetAt,
        })
        .from(deploymentsTable)
        .innerJoin(applicationsTable, eq(applicationsTable.id, deploymentsTable.applicationId))
        .where(of(deploymentsTable.projectId))
        .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id)),
    ]);
    const applicationsOf = Map.groupBy(applications, (row) => row.projectId);
    const environmentsOf = Map.groupBy(environments, (row) => row.projectId);
    const deploymentsOf = Map.groupBy(deployments, (row) => row.environmentId);
    return projects.map((project) => ({
      id: project.id,
      slug: project.slug,
      name: project.name,
      icon: project.icon as Project["icon"],
      color: project.color as Project["color"],
      description: project.description,
      tags: project.tags,
      group: project.group,
      createdAt: project.createdAt.toISOString(),
      applications: (applicationsOf.get(project.id) ?? []).map(applicationOf),
      environments: (environmentsOf.get(project.id) ?? []).map((row) => {
        const deployed = (deploymentsOf.get(row.id) ?? []).map((deployment) => ({
          applicationId: deployment.applicationId,
          url: deployment.url,
          keySetAt: deployment.keySetAt?.toISOString() ?? null,
        }));
        return {
          id: row.id,
          slug: row.slug,
          name: row.name,
          icon: row.icon as Environment["icon"],
          color: row.color as Environment["color"],
          branch: row.branch,
          protected: row.protected,
          deployedByTool: row.deployedByTool,
          readByBrowser: row.readByBrowser,
          createdAt: row.createdAt.toISOString(),
          deployments: deployed,
        };
      }),
    }));
  }

  private async project(projectId: string) {
    const [project] = await this.read([projectId]);
    if (!project) {
      throw new NotFoundException("No such project");
    }
    return project;
  }

  private async environment(projectId: string, environmentId: string): Promise<Environment> {
    const environment = (await this.project(projectId)).environments.find(
      (item) => item.id === environmentId,
    );
    if (!environment) {
      throw new NotFoundException("No such environment in this project");
    }
    return environment;
  }

  list(): Promise<Project[]> {
    return this.read();
  }

  /** A project, with its applications and its first environment if the form gives them. */
  async create(body: z.output<typeof createProjectSchema>): Promise<Project> {
    const id = await withSlug(
      PROJECT_SLUG,
      body.slug,
      slugOf(body.name, "projet"),
      async () =>
        (await this.db.select({ slug: projectsTable.slug }).from(projectsTable)).map(
          (row) => row.slug,
        ),
      (slug) =>
        this.db.transaction(async (tx) => {
          const [project] = await tx
            .insert(projectsTable)
            .values({ slug, name: body.name, icon: body.icon ?? null, color: body.color ?? null })
            .returning({ id: projectsTable.id });
          const applications =
            body.applications && body.applications.length > 0
              ? await tx
                  .insert(applicationsTable)
                  .values(body.applications.map((item) => ({ projectId: project!.id, ...item })))
                  .returning()
              : [];
          if (body.environment) {
            const inputs = new Map(
              body.environment.deployments.map((item) => [item.application, item]),
            );
            if (
              inputs.size !== applications.length ||
              applications.some((row) => !inputs.has(row.slug))
            ) {
              throw new BadRequestException(
                "The environment says what it deploys of each application of the project, once",
              );
            }
            const [environment] = await tx
              .insert(environmentsTable)
              .values({
                projectId: project!.id,
                // The first environment of a new project: no identifier is taken yet.
                slug:
                  body.environment.slug ??
                  freeSlug(slugOf(body.environment.name, "environnement"), new Set()),
                name: body.environment.name,
                icon: body.environment.icon ?? null,
                color: body.environment.color ?? null,
              })
              .returning();
            for (const application of applications) {
              await this.deploy(
                tx,
                environment!,
                application,
                inputs.get(application.slug)!,
                undefined,
              );
            }
          }
          return project!.id;
        }),
    );
    return this.project(id);
  }

  /**
   * Its name, and what the form gives besides: its icon and colour (null takes them away), its
   * description, its tags and its group (null: none).
   */
  async rename(
    projectId: string,
    { name, icon, color, description, tags, group }: z.output<typeof renameProjectSchema>,
  ): Promise<Project> {
    const renamed = await this.db
      .update(projectsTable)
      .set({
        name,
        ...(icon === undefined ? {} : { icon }),
        ...(color === undefined ? {} : { color }),
        ...(description === undefined ? {} : { description }),
        ...(tags === undefined ? {} : { tags }),
        ...(group === undefined ? {} : { group }),
      })
      .where(eq(projectsTable.id, projectId))
      .returning({ id: projectsTable.id });
    if (renamed.length === 0) {
      throw new NotFoundException("No such project");
    }
    return this.project(projectId);
  }

  async remove(projectId: string) {
    const deleted = await this.db
      .delete(projectsTable)
      .where(eq(projectsTable.id, projectId))
      .returning({ id: projectsTable.id });
    if (deleted.length === 0) {
      throw new NotFoundException("No such project");
    }
  }

  /** The project row, locked until the end of `tx`: writes that count its children wait. */
  private async lockProject(tx: Tx, projectId: string) {
    const [project] = await tx
      .select({ id: projectsTable.id })
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId))
      .for("update");
    if (!project) {
      throw new NotFoundException("No such project");
    }
  }

  async addApplication(
    projectId: string,
    body: z.output<typeof newApplicationSchema>,
  ): Promise<Application> {
    try {
      const application = await this.db.transaction(async (tx) => {
        await this.lockProject(tx, projectId);
        const [{ applications } = { applications: 0 }] = await tx
          .select({ applications: count() })
          .from(applicationsTable)
          .where(eq(applicationsTable.projectId, projectId));
        if (applications >= MAX_APPLICATIONS) {
          throw new BadRequestException(`A project has ${MAX_APPLICATIONS} applications at most`);
        }
        const [row] = await tx
          .insert(applicationsTable)
          .values({ projectId, ...body })
          .returning();
        return applicationOf(row!);
      });
      // Dev runs each API of the project: a new one too. A web app it does not deploy yet.
      if (application.type === "api") {
        this.dev.inBackground(projectId, () => this.dev.redeploy(projectId));
      }
      return application;
    } catch (error) {
      throw (
        conflictOf(error, isUniqueViolation(error, APPLICATION_SLUG) ? body.slug : body.name) ??
        error
      );
    }
  }

  /** Its name, and its group when the body says one, or null to take it out of its group. */
  async renameApplication(
    projectId: string,
    applicationId: string,
    { name, group }: z.output<typeof renameApplicationSchema>,
  ): Promise<Application> {
    try {
      const [row] = await this.db
        .update(applicationsTable)
        .set({ name, ...(group === undefined ? {} : { group }) })
        .where(
          and(eq(applicationsTable.id, applicationId), eq(applicationsTable.projectId, projectId)),
        )
        .returning();
      if (!row) {
        throw new NotFoundException("No such application in this project");
      }
      return applicationOf(row);
    } catch (error) {
      throw conflictOf(error, name) ?? error;
    }
  }

  /**
   * Removes an application: every environment forgets its address and its key. Under the lock of
   * its project, which the writes that read its applications take too: an environment saved
   * meanwhile never names one that is gone.
   */
  async removeApplication(projectId: string, applicationId: string) {
    const [deleted] = await this.db.transaction(async (tx) => {
      await this.lockProject(tx, projectId);
      return tx
        .delete(applicationsTable)
        .where(
          and(eq(applicationsTable.id, applicationId), eq(applicationsTable.projectId, projectId)),
        )
        .returning({ type: applicationsTable.type });
    });
    if (!deleted) {
      throw new NotFoundException("No such application in this project");
    }
    // Dev runs each API of the project: one less now. A web app it does not deploy yet.
    if (deleted.type === "api") {
      this.dev.inBackground(projectId, () => this.dev.redeploy(projectId));
    }
  }

  /** An environment, and what it deploys of each application of the project. */
  async addEnvironment(
    projectId: string,
    body: z.output<typeof environmentDeploymentsSchema>,
  ): Promise<Environment> {
    noManualDeployment(body);
    let id: string;
    try {
      id = await withSlug(
        ENVIRONMENT_SLUG,
        body.slug,
        slugOf(body.name, "environnement"),
        async () =>
          (
            await this.db
              .select({ slug: environmentsTable.slug })
              .from(environmentsTable)
              .where(eq(environmentsTable.projectId, projectId))
          ).map((row) => row.slug),
        (slug) =>
          this.db.transaction(async (tx) => {
            await this.lockProject(tx, projectId);
            const applications = await this.applicationsOf(tx, projectId);
            const [environment] = await tx
              .insert(environmentsTable)
              .values({
                projectId,
                slug,
                name: body.name,
                icon: body.icon ?? null,
                color: body.color ?? null,
                branch: body.branch ?? null,
                protected: body.protected ?? false,
                deployedByTool: body.deployedByTool ?? false,
                readByBrowser: body.readByBrowser ?? false,
              })
              .returning();
            if (environment!.deployedByTool) {
              await this.dev.deploy(tx, environment!);
              return environment!.id;
            }
            const inputs = covering(applications, body.deployments);
            for (const application of applications) {
              await this.deploy(
                tx,
                environment!,
                application,
                inputs.get(application.id)!,
                undefined,
              );
            }
            return environment!.id;
          }),
      );
    } catch (error) {
      throw conflictOf(error, body.name) ?? error;
    }
    return this.environment(projectId, id);
  }

  /**
   * Its name, and what it deploys of each application, in one transaction. A key left out stays,
   * at the same address only; an application no longer deployed is forgotten, with its key.
   */
  async saveEnvironment(
    projectId: string,
    environmentId: string,
    body: z.output<typeof saveEnvironmentSchema>,
  ): Promise<Environment> {
    noManualDeployment(body);
    let stoppedDev: boolean;
    try {
      stoppedDev = await this.db.transaction(async (tx) => {
        await this.lockProject(tx, projectId);
        const [before] = await tx
          .select({
            deployedByTool: environmentsTable.deployedByTool,
            branch: environmentsTable.branch,
          })
          .from(environmentsTable)
          .where(
            and(
              eq(environmentsTable.id, environmentId),
              eq(environmentsTable.projectId, projectId),
            ),
          );
        const [environment] = await tx
          .update(environmentsTable)
          .set({
            name: body.name,
            ...(body.icon === undefined ? {} : { icon: body.icon }),
            ...(body.color === undefined ? {} : { color: body.color }),
            ...(body.branch === undefined ? {} : { branch: body.branch }),
            ...(body.protected === undefined ? {} : { protected: body.protected }),
            ...(body.deployedByTool === undefined ? {} : { deployedByTool: body.deployedByTool }),
            ...(body.readByBrowser === undefined ? {} : { readByBrowser: body.readByBrowser }),
          })
          .where(
            and(
              eq(environmentsTable.id, environmentId),
              eq(environmentsTable.projectId, projectId),
            ),
          )
          .returning();
        if (!environment || !before) {
          throw new NotFoundException("No such environment in this project");
        }
        if (environment.deployedByTool) {
          if (!before.deployedByTool) {
            // Its addresses and keys given by hand go: the executor gives its own, and a key
            // typed for another address never reaches it.
            await tx
              .delete(deploymentsTable)
              .where(eq(deploymentsTable.environmentId, environment.id));
          }
          // Dev deploys when it becomes Dev, or when it runs another branch now: a new name, icon
          // or protection changes nothing of what it runs.
          if (
            !before.deployedByTool ||
            (before.branch ?? DEV_BRANCH) !== (environment.branch ?? DEV_BRANCH)
          ) {
            await this.dev.deploy(tx, environment);
          }
          return false;
        }
        // An environment that stops being Dev takes the addresses of the form, all checked before
        // the executor drops its Dev, once this is committed.
        const applications = await this.applicationsOf(tx, projectId);
        const inputs = covering(applications, body.deployments);
        const existing = new Map(
          (
            await tx
              .select()
              .from(deploymentsTable)
              .where(eq(deploymentsTable.environmentId, environment.id))
          ).map((row) => [row.applicationId, row]),
        );
        for (const application of applications) {
          await this.deploy(
            tx,
            environment,
            application,
            inputs.get(application.id)!,
            existing.get(application.id),
          );
        }
        return before.deployedByTool && !environment.deployedByTool;
      });
    } catch (error) {
      throw conflictOf(error, body.name) ?? error;
    }
    if (stoppedDev) await this.dropDev(projectId);
    return this.environment(projectId, environmentId);
  }

  private applicationsOf(tx: Tx, projectId: string) {
    return tx
      .select({ id: applicationsTable.id, type: applicationsTable.type })
      .from(applicationsTable)
      .where(eq(applicationsTable.projectId, projectId))
      .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id));
  }

  /**
   * Writes what an environment deploys of an application. An API needs its key, except at the
   * address its kept key was sealed for; a web app takes none.
   */
  private async deploy(
    tx: Tx,
    environment: { id: string; projectId: string; readByBrowser: boolean },
    application: { id: string; type: ApplicationType },
    input: DeploymentInput,
    existing: DeploymentRow | undefined,
  ) {
    if (!input.deployed) {
      if (existing) {
        await tx.delete(deploymentsTable).where(eq(deploymentsTable.id, existing.id));
      }
      return;
    }
    const id = existing?.id ?? randomUUIDv7();
    let adminKey: string | null = null;
    let keySetAt: Date | null = null;
    if (application.type === "web") {
      if (input.key !== undefined) {
        throw new BadRequestException("A web app has no key: the platform reads its page only");
      }
    } else if (environment.readByBrowser) {
      // Local: its key stays in the browser; one kept from before it was Local is forgotten.
    } else if (input.key !== undefined) {
      adminKey = this.vault.seal(input.key, { deploymentId: id, url: input.url });
      keySetAt = new Date();
    } else if (existing?.adminKey && existing.url === input.url) {
      adminKey = existing.adminKey;
      keySetAt = existing.keySetAt;
    } else {
      throw new BadRequestException(
        existing
          ? "A new address needs the key again: a kept key never goes to another address"
          : "An API needs its ADMIN_API_KEY",
      );
    }
    const values = { url: input.url, adminKey, keySetAt };
    if (existing) {
      await tx.update(deploymentsTable).set(values).where(eq(deploymentsTable.id, existing.id));
    } else {
      await tx.insert(deploymentsTable).values({
        id,
        projectId: environment.projectId,
        environmentId: environment.id,
        applicationId: application.id,
        ...values,
      });
    }
  }

  async removeEnvironment(projectId: string, environmentId: string) {
    const deleted = await this.db
      .delete(environmentsTable)
      .where(
        and(eq(environmentsTable.id, environmentId), eq(environmentsTable.projectId, projectId)),
      )
      .returning({ id: environmentsTable.id, deployedByTool: environmentsTable.deployedByTool });
    if (deleted.length === 0) {
      throw new NotFoundException("No such environment in this project");
    }
    if (deleted[0]!.deployedByTool) await this.dropDev(projectId);
  }

  /**
   * Stops the Dev of a project once the change that ends it is committed: its applications stop
   * and its database goes. An executor that does not answer keeps them until the project goes,
   * or has a Dev again, which takes them back.
   */
  private dropDev(projectId: string) {
    return bestEffort(this.logger, `Dev of ${projectId} not removed`, () =>
      this.dev.remove(projectId),
    );
  }

  /**
   * What an environment deploys, in the order the applications were declared: each address, and
   * for an API a way to its admin API, its key opened only when it is called.
   */
  async deployed({
    projectId,
    environmentId,
  }: {
    projectId: string;
    environmentId: string;
  }): Promise<Deployed[]> {
    const [environment] = await this.db
      .select({
        id: environmentsTable.id,
        deployedByTool: environmentsTable.deployedByTool,
        readByBrowser: environmentsTable.readByBrowser,
      })
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.id, environmentId), eq(environmentsTable.projectId, projectId)),
      );
    if (!environment) {
      throw new NotFoundException("No such environment in this project");
    }
    if (environment.readByBrowser) {
      throw new ConflictException(
        "This environment is read by the browser, on the machine of its developer: the platform never calls it",
      );
    }
    // Its kept description is read only when an application fails to give its own.
    const rows = await this.db
      .select({
        id: deploymentsTable.id,
        applicationId: deploymentsTable.applicationId,
        url: deploymentsTable.url,
        adminKey: deploymentsTable.adminKey,
        slug: applicationsTable.slug,
        name: applicationsTable.name,
        type: applicationsTable.type,
      })
      .from(deploymentsTable)
      .innerJoin(applicationsTable, eq(applicationsTable.id, deploymentsTable.applicationId))
      .where(eq(deploymentsTable.environmentId, environment.id))
      .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id));
    return rows.map((row) => ({
      deploymentId: row.id,
      applicationId: row.applicationId,
      slug: row.slug,
      name: row.name,
      type: row.type,
      url: row.url,
      ...(environment.deployedByTool ? { dev: true } : {}),
      target: () => this.open(row, environment.deployedByTool),
      kept: () => this.keptPlan(row.id),
    }));
  }

  /**
   * The last description a deployment gave, with when it was read: none before a first one.
   * keepPlan writes the two together.
   */
  private async keptPlan(deploymentId: string) {
    const [row] = await this.db
      .select({ plan: deploymentsTable.plan, readAt: deploymentsTable.planReadAt })
      .from(deploymentsTable)
      .where(eq(deploymentsTable.id, deploymentId));
    return row?.plan && row.readAt ? { plan: row.plan as AdminApp, readAt: row.readAt } : null;
  }

  /**
   * The admin API of a deployment, its key opened. A key that does not open for this deployment
   * and its address (its row was changed outside the platform) is never sent: it fails, as an
   * error of the platform.
   */
  private async open(row: { id: string; url: string; adminKey: string | null }, dev = false) {
    if (!row.adminKey) {
      throw new NotFoundException("No key is kept for this API");
    }
    const key = this.vault.open(row.adminKey, { deploymentId: row.id, url: row.url });
    return { url: row.url, key, ...(dev ? { dev: true } : {}) };
  }

  /**
   * Keeps the last description an app gave, when it changed or was kept long ago. Only while the
   * deployment is still at the address it was read from: a read that left before the address
   * changed never writes over what the new address says.
   */
  async keepPlan(deploymentId: string, url: string, plan: AdminApp) {
    const json = JSON.stringify(plan);
    await this.db
      .update(deploymentsTable)
      .set({ plan, planReadAt: sql`now()` })
      .where(
        and(
          eq(deploymentsTable.id, deploymentId),
          eq(deploymentsTable.url, url),
          sql`(${deploymentsTable.plan} is distinct from ${json}::jsonb
            or ${deploymentsTable.planReadAt} is null
            or ${deploymentsTable.planReadAt} < now() - ${PLAN_REFRESH}::interval)`,
        ),
      );
  }

  /** Where the boxes of the Flux of a project sit, or none placed yet. */
  async layout(projectId: string) {
    await this.project(projectId);
    const [row] = await this.db
      .select()
      .from(fluxLayoutsTable)
      .where(eq(fluxLayoutsTable.projectId, projectId));
    return { boxes: row?.boxes ?? {}, updatedAt: row?.updatedAt.toISOString() ?? null };
  }

  /** The whole layout, the last one saved winning; boxes of applications it no longer has left out. */
  async saveLayout(projectId: string, boxes: Record<string, FluxPosition>) {
    const applications = new Set(
      (await this.project(projectId)).applications.map((application) => `app:${application.id}`),
    );
    const kept = Object.fromEntries(
      Object.entries(boxes).filter(([key]) => key === "database" || applications.has(key)),
    );
    try {
      await this.db
        .insert(fluxLayoutsTable)
        .values({ projectId, boxes: kept })
        .onConflictDoUpdate({
          target: fluxLayoutsTable.projectId,
          set: { boxes: kept, updatedAt: sql`now()` },
        });
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new NotFoundException("No such project");
      }
      throw error;
    }
    return this.layout(projectId);
  }

  /**
   * The key the platform keeps for an application of an environment, opened to test the address
   * the form shows: at the address it was sealed for only, else a 400 and nothing is sent.
   */
  async keptKey(
    {
      projectId,
      environmentId,
      applicationId,
    }: Record<"projectId" | "environmentId" | "applicationId", string>,
    url: string,
  ) {
    const [row] = await this.db
      .select({
        id: deploymentsTable.id,
        url: deploymentsTable.url,
        adminKey: deploymentsTable.adminKey,
      })
      .from(deploymentsTable)
      .where(
        and(
          eq(deploymentsTable.projectId, projectId),
          eq(deploymentsTable.environmentId, environmentId),
          eq(deploymentsTable.applicationId, applicationId),
        ),
      );
    if (!row?.adminKey) {
      throw new BadRequestException("The platform keeps no key for this application here: give it");
    }
    if (row.url !== url) {
      throw new BadRequestException(
        "The kept key goes to its own address only: give the key for this one",
      );
    }
    return this.vault.open(row.adminKey, { deploymentId: row.id, url: row.url });
  }
}

function applicationOf(row: typeof applicationsTable.$inferSelect): Application {
  return { id: row.id, slug: row.slug, name: row.name, type: row.type, group: row.group };
}

/**
 * What the form says of each application, by id: every application of the project once, as the
 * form knew them. An application added or removed meanwhile makes it out of date: a 409.
 */
function covering<Input extends { application: string }>(
  applications: { id: string }[],
  inputs: Input[],
): Map<string, Input> {
  const byApplication = new Map(inputs.map((input) => [input.application, input]));
  if (
    byApplication.size !== applications.length ||
    applications.some((application) => !byApplication.has(application.id))
  ) {
    throw new ConflictException(
      "The form is out of date: the applications of the project changed meanwhile",
    );
  }
  return byApplication;
}
