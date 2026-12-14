import { randomUUIDv7 } from "node:crypto";

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  applicationsTable,
  type Db,
  deploymentsTable,
  environmentsTable,
  projectsTable,
  repositoriesTable,
} from "@repo/db";
import type { Deployed } from "@repo/environment-reader";
import {
  type AdminApp,
  type Application,
  type ApplicationType,
  type createProjectSchema,
  type Environment,
  FIXED_ENVIRONMENTS,
  freeSlug,
  type Project,
  type renameApplicationSchema,
  type renameProjectSchema,
  type saveEnvironmentSchema,
  slugOf,
} from "@repo/schemas";
import { and, asc, type Column, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import { isUniqueViolation } from "#src/postgres-errors";
import { applicationOf } from "#src/projects/applications.service";
import { DEV_BRANCH, DevService } from "#src/projects/dev.service";
import {
  type EnvironmentKey,
  environmentKey,
  sealedKey,
  urlsOf,
} from "#src/projects/environment-key";
import { KeyVault } from "#src/projects/key-vault";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DeploymentRow = typeof deploymentsTable.$inferSelect;

/** What a form says an environment deploys of an application. */
type DeploymentInput =
  | { deployed: true; url: string; key?: string | undefined }
  | { deployed: false };

/** The unique indexes, which drizzle-kit names: a 409 says which one refused. */
const PROJECT_SLUG = "projects_slug_index";
const ENVIRONMENT_NAME = "environments_project_id_name_index";
const APPLICATION_SLUG = "applications_project_id_slug_index";
const APPLICATION_NAME = "applications_project_id_name_index";

/** Another request took the identifier between the read and the write: so many tries at most. */
const SLUG_TRIES = 5;

/** A kept description is written again after this long even unchanged: « lue il y a » stays true. */
const PLAN_REFRESH = "5 minutes";

/** Where an environment comes in its project: Local, Dev, Staging, Production. */
const RANK = new Map<string, number>(
  FIXED_ENVIRONMENTS.map((environment, index) => [environment.slug, index]),
);
const rankOf = (environment: { slug: string }) => RANK.get(environment.slug) ?? RANK.size;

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
  return undefined;
}

/**
 * Dev names no address: the tool takes those of the executor. Local names no key: the browser
 * keeps it, and the platform never calls Local (ADR 0020).
 */
function noManualDeployment(
  environment: { deployedByTool: boolean; readByBrowser: boolean },
  deployments: DeploymentInput[],
  key: string | undefined,
) {
  if (environment.deployedByTool && deployments.some((input) => input.deployed)) {
    throw new BadRequestException(
      "An environment the tool deploys takes no address: the executor gives them",
    );
  }
  if (
    environment.readByBrowser &&
    (key !== undefined || deployments.some((input) => input.deployed && input.key))
  ) {
    throw new BadRequestException(
      "An environment the browser reads takes no key: it stays in the browser",
    );
  }
}

@Injectable()
export class ProjectsService {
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
          type: applicationsTable.type,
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
      environments: (environmentsOf.get(project.id) ?? [])
        .toSorted((one, other) => rankOf(one) - rankOf(other))
        .map((row) => {
          const deployed = (deploymentsOf.get(row.id) ?? []).map((deployment) => ({
            applicationId: deployment.applicationId,
            url: deployment.url,
            // When the key of the environment was given, for an address it goes to (ADR 0022).
            // Before its first use, the environment has none yet: each API's own says.
            keySetAt:
              deployment.type === "web"
                ? null
                : row.adminKey
                  ? row.keyUrls.includes(deployment.url)
                    ? (row.keySetAt?.toISOString() ?? null)
                    : null
                  : (deployment.keySetAt?.toISOString() ?? null),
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

  /**
   * A project, with its applications if the form gives them, and its four environments. Dev
   * deploys once the project has its code: its repository is made after it.
   */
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
          if (body.applications && body.applications.length > 0) {
            await tx
              .insert(applicationsTable)
              .values(body.applications.map((item) => ({ projectId: project!.id, ...item })));
          }
          await tx
            .insert(environmentsTable)
            .values(
              FIXED_ENVIRONMENTS.map((environment) => ({ projectId: project!.id, ...environment })),
            );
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
   * Its name, its look, its branch, and what it deploys of each application, in one transaction.
   * A key left out stays, at the same address only; an application no longer deployed is
   * forgotten, with its key. What it is (Local, Dev) stays as the project was made.
   */
  async saveEnvironment(
    projectId: string,
    environmentId: string,
    body: z.output<typeof saveEnvironmentSchema>,
  ): Promise<Environment> {
    try {
      await this.db.transaction(async (tx) => {
        await this.lockProject(tx, projectId);
        const where = and(
          eq(environmentsTable.id, environmentId),
          eq(environmentsTable.projectId, projectId),
        );
        const [before] = await tx
          .select({
            deployedByTool: environmentsTable.deployedByTool,
            readByBrowser: environmentsTable.readByBrowser,
            branch: environmentsTable.branch,
          })
          .from(environmentsTable)
          .where(where);
        if (!before) {
          throw new NotFoundException("No such environment in this project");
        }
        noManualDeployment(before, body.deployments, body.key);
        const [environment] = await tx
          .update(environmentsTable)
          .set({
            name: body.name,
            ...(body.icon === undefined ? {} : { icon: body.icon }),
            ...(body.color === undefined ? {} : { color: body.color }),
            ...(body.branch === undefined ? {} : { branch: body.branch }),
            ...(body.protected === undefined ? {} : { protected: body.protected }),
          })
          .where(where)
          .returning();
        if (environment!.deployedByTool) {
          // Dev deploys again when it runs another branch now: a new name, icon or protection
          // changes nothing of what it runs. Before the project has its code, it waits for it:
          // the repository, once made, deploys it on the branch saved here.
          if (
            (before.branch ?? DEV_BRANCH) !== (environment!.branch ?? DEV_BRANCH) &&
            (await this.hasRepository(tx, projectId))
          ) {
            await this.dev.deploy(tx, environment!);
          }
          return;
        }
        const applications = await this.applicationsOf(tx, projectId);
        const inputs = covering(applications, body.deployments);
        // Read before the addresses change: a key from before the single key vouches only for
        // the address it was sealed for.
        const kept = environment!.readByBrowser
          ? null
          : await environmentKey(tx, this.vault, environment!.id);
        const existing = new Map(
          (
            await tx
              .select()
              .from(deploymentsTable)
              .where(eq(deploymentsTable.environmentId, environmentId))
          ).map((row) => [row.applicationId, row]),
        );
        for (const application of applications) {
          await this.deploy(
            tx,
            environment!,
            application,
            inputs.get(application.id)!,
            existing.get(application.id),
          );
        }
        await this.saveKey(tx, environment!, applications, inputs, body.key, kept);
      });
    } catch (error) {
      throw conflictOf(error, body.name) ?? error;
    }
    return this.environment(projectId, environmentId);
  }

  private async hasRepository(tx: Tx, projectId: string) {
    const [repository] = await tx
      .select({ projectId: repositoriesTable.projectId })
      .from(repositoriesTable)
      .where(eq(repositoriesTable.projectId, projectId));
    return repository !== undefined;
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
    if (application.type === "web" && input.key !== undefined) {
      throw new BadRequestException("A web app has no key: the platform reads its page only");
    }
    // The key is the environment's (saveKey). That of each deployment, from before the single
    // key, is left as it was: the environment's first use read it.
    const values = { url: input.url };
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

  /**
   * The key the APIs of an environment share (ADR 0022), as its form saves it. A key typed, in
   * the field of the environment or in that of one of its APIs, becomes it, sealed for the
   * addresses of its APIs; two different ones are refused. Without one, the kept key goes on to
   * the addresses it already went to, never to a new one: that needs the key again. Local keeps
   * none, its key stays in the browser.
   */
  private async saveKey(
    tx: Tx,
    environment: { id: string; readByBrowser: boolean },
    applications: { id: string; type: ApplicationType }[],
    inputs: Map<string, DeploymentInput>,
    given: string | undefined,
    kept: EnvironmentKey | null,
  ) {
    const where = eq(environmentsTable.id, environment.id);
    if (environment.readByBrowser) {
      // One kept from before it was Local is forgotten.
      await tx
        .update(environmentsTable)
        .set({ adminKey: null, keySetAt: null, keyUrls: [] })
        .where(where);
      return;
    }
    const typed = new Set(given === undefined ? [] : [given]);
    const urls: string[] = [];
    for (const application of applications) {
      const input = inputs.get(application.id)!;
      if (!input.deployed || application.type !== "api") continue;
      urls.push(input.url);
      if (input.key !== undefined) typed.add(input.key);
    }
    if (typed.size > 1) {
      throw new BadRequestException(
        "The APIs of an environment share one key: give each the same ADMIN_API_KEY",
      );
    }
    const [key] = typed;
    if (key !== undefined) {
      await tx
        .update(environmentsTable)
        .set(sealedKey(this.vault, environment.id, key, urls, new Date()))
        .where(where);
      return;
    }
    const away = urls.filter((url) => !kept?.urls.includes(url));
    if (away.length > 0) {
      throw new BadRequestException(
        kept
          ? "A new address needs the key again: a kept key never goes to another address"
          : "An API needs its ADMIN_API_KEY",
      );
    }
    // Fewer addresses (an API no longer deployed, or one that left): sealed again for those left.
    if (kept && urlsOf(urls).join(" ") !== urlsOf(kept.urls).join(" ")) {
      await tx
        .update(environmentsTable)
        .set(sealedKey(this.vault, environment.id, kept.key, urls, kept.setAt))
        .where(where);
    }
  }

  /**
   * Refuses to write the data of a protected environment (403): in the tool, its rows are read
   * only, and change in Local and in the environments that are not protected. None is a 404.
   * `why` says what is refused, when it is more than a row.
   */
  async refuseProtected(
    {
      projectId,
      environmentId,
    }: {
      projectId: string;
      environmentId: string;
    },
    why = "This environment is protected: its data is read only here, and changes in Local and in the environments that are not protected",
  ) {
    const [environment] = await this.db
      .select({ protected: environmentsTable.protected })
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.id, environmentId), eq(environmentsTable.projectId, projectId)),
      );
    if (!environment) {
      throw new NotFoundException("No such environment in this project");
    }
    if (environment.protected) {
      throw new ForbiddenException(why);
    }
  }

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
      target: () => this.open(environment.id, row.url, environment.deployedByTool),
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
   * The admin API at `url`, with the key of its environment opened. The key goes only to an
   * address it was sealed for; one that does not open (its row was changed outside the platform)
   * is never sent: it fails, as an error of the platform.
   */
  private async open(environmentId: string, url: string, dev = false) {
    const kept = await environmentKey(this.db, this.vault, environmentId);
    if (!kept) {
      throw new NotFoundException("No key is kept for this API");
    }
    // An address the platform did not seal the key for: the row changed outside it.
    if (!kept.urls.includes(url)) {
      throw new Error(
        `The key of environment ${environmentId} does not go to ${url}: give it again`,
      );
    }
    return { url, key: kept.key, ...(dev ? { dev: true } : {}) };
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
      .select({ id: deploymentsTable.id })
      .from(deploymentsTable)
      .where(
        and(
          eq(deploymentsTable.projectId, projectId),
          eq(deploymentsTable.environmentId, environmentId),
          eq(deploymentsTable.applicationId, applicationId),
        ),
      );
    const kept = row ? await environmentKey(this.db, this.vault, environmentId) : null;
    if (!kept) {
      throw new BadRequestException("The platform keeps no key for this application here: give it");
    }
    if (!kept.urls.includes(url)) {
      throw new BadRequestException(
        "The kept key goes to its own addresses only: give the key for this one",
      );
    }
    return kept.key;
  }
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
