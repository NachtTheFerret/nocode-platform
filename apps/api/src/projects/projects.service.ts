import { randomUUIDv7 } from "node:crypto";

import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  applicationsTable,
  type Db,
  deploymentsTable,
  environmentsTable,
  projectsTable,
} from "@repo/db";
import { type Environment, freeSlug, type Project, slugOf } from "@repo/schemas";
import { and, asc, eq, isNotNull } from "drizzle-orm";

import { DB } from "#src/database";
import type { AdminTarget } from "#src/projects/admin-client";
import { KeyVault } from "#src/projects/key-vault";

type EnvironmentRow = typeof environmentsTable.$inferSelect;

/**
 * An environment as the platform shows it: never a key, sealed or not. Its address is that of the
 * first application it deploys; it deploys one at least until environments are made with their
 * applications.
 */
function environmentOf(row: EnvironmentRow, url: string | undefined): Environment {
  return { id: row.id, name: row.name, url: url ?? "", createdAt: row.createdAt.toISOString() };
}

/** The code of the error Postgres refused a statement with, under the error of Drizzle. */
function pgCode(error: unknown) {
  return (error as { cause?: { code?: string } }).cause?.code;
}

/** The unique index or the constraint Postgres refused a statement on. */
function pgConstraint(error: unknown) {
  return (error as { cause?: { constraint?: string } }).cause?.constraint;
}

/** Postgres refuses a row that a unique index already has. */
const UNIQUE_VIOLATION = "23505";
/** Postgres refuses a row whose parent is not there. */
const FOREIGN_KEY_VIOLATION = "23503";

/** The unique indexes of the identifiers, which drizzle-kit names. */
const PROJECT_SLUG = "projects_slug_index";
const ENVIRONMENT_SLUG = "environments_project_id_slug_index";

/** Another request took the identifier between the read and the write: so many tries at most. */
const SLUG_TRIES = 5;

/** The application an environment made before applications were declared deploys. */
const MAIN_API = { slug: "api", name: "API principale", type: "api" } as const;

/** Tries `write` with a free identifier, again with another if a request took it meanwhile. */
async function withFreeSlug<T>(
  index: string,
  taken: () => Promise<string[]>,
  base: string,
  write: (slug: string) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const slug = freeSlug(base, new Set(await taken()));
    try {
      return await write(slug);
    } catch (error) {
      if (
        attempt < SLUG_TRIES &&
        pgCode(error) === UNIQUE_VIOLATION &&
        pgConstraint(error) === index
      ) {
        continue;
      }
      throw error;
    }
  }
}

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KeyVault) private readonly vault: KeyVault,
  ) {}

  async list(): Promise<Project[]> {
    const [projects, environments, deployments] = await Promise.all([
      this.db.select().from(projectsTable).orderBy(asc(projectsTable.name), asc(projectsTable.id)),
      this.db
        .select()
        .from(environmentsTable)
        .orderBy(asc(environmentsTable.createdAt), asc(environmentsTable.id)),
      // In the order the applications were declared: an environment's address is its first one's.
      this.db
        .select({ environmentId: deploymentsTable.environmentId, url: deploymentsTable.url })
        .from(deploymentsTable)
        .innerJoin(applicationsTable, eq(applicationsTable.id, deploymentsTable.applicationId))
        .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id)),
    ]);
    const byProject = Map.groupBy(environments, (environment) => environment.projectId);
    const urlOf = new Map<string, string>();
    for (const { environmentId, url } of deployments) {
      if (!urlOf.has(environmentId)) {
        urlOf.set(environmentId, url);
      }
    }
    return projects.map((project) => ({
      id: project.id,
      name: project.name,
      createdAt: project.createdAt.toISOString(),
      environments: (byProject.get(project.id) ?? []).map((row) =>
        environmentOf(row, urlOf.get(row.id)),
      ),
    }));
  }

  async create(name: string): Promise<Project> {
    const project = await withFreeSlug(
      PROJECT_SLUG,
      async () =>
        (await this.db.select({ slug: projectsTable.slug }).from(projectsTable)).map(
          (row) => row.slug,
        ),
      slugOf(name, "projet"),
      async (slug) => (await this.db.insert(projectsTable).values({ slug, name }).returning())[0]!,
    );
    return { id: project.id, name, createdAt: project.createdAt.toISOString(), environments: [] };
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

  /**
   * An environment, and the deployment of the first API of the project at its address, with its
   * key: the API « API principale » (`api`), declared now if the project has none.
   */
  async addEnvironment(
    projectId: string,
    environment: { name: string; url: string; key: string },
  ): Promise<Environment> {
    try {
      return await withFreeSlug(
        ENVIRONMENT_SLUG,
        async () =>
          (
            await this.db
              .select({ slug: environmentsTable.slug })
              .from(environmentsTable)
              .where(eq(environmentsTable.projectId, projectId))
          ).map((row) => row.slug),
        slugOf(environment.name, "environnement"),
        (slug) =>
          this.db.transaction(async (tx) => {
            await tx
              .insert(applicationsTable)
              .values({ projectId, ...MAIN_API })
              .onConflictDoNothing({
                target: [applicationsTable.projectId, applicationsTable.slug],
              });
            const [application] = await tx
              .select({ id: applicationsTable.id })
              .from(applicationsTable)
              .where(
                and(eq(applicationsTable.projectId, projectId), eq(applicationsTable.type, "api")),
              )
              .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id))
              .limit(1);
            const [row] = await tx
              .insert(environmentsTable)
              .values({ projectId, slug, name: environment.name })
              .returning();
            // Made here, not by Postgres: the key is sealed for this id before the row exists.
            const deploymentId = randomUUIDv7();
            await tx.insert(deploymentsTable).values({
              id: deploymentId,
              projectId,
              environmentId: row!.id,
              applicationId: application!.id,
              url: environment.url,
              adminKey: this.vault.seal(environment.key, { deploymentId, url: environment.url }),
              keySetAt: new Date(),
            });
            return environmentOf(row!, environment.url);
          }),
      );
    } catch (error) {
      // The constraints answer, in the statement itself: a project removed meanwhile is a 404.
      if (pgCode(error) === UNIQUE_VIOLATION && pgConstraint(error) !== ENVIRONMENT_SLUG) {
        throw new ConflictException(`The project has an environment named ${environment.name}`);
      }
      if (pgCode(error) === FOREIGN_KEY_VIOLATION) {
        throw new NotFoundException("No such project");
      }
      throw error;
    }
  }

  async removeEnvironment(projectId: string, environmentId: string) {
    const deleted = await this.db
      .delete(environmentsTable)
      .where(
        and(eq(environmentsTable.id, environmentId), eq(environmentsTable.projectId, projectId)),
      )
      .returning({ id: environmentsTable.id });
    if (deleted.length === 0) {
      throw new NotFoundException("No such environment in this project");
    }
  }

  /**
   * Where to call the admin API of an environment, with its key opened for the call: its first
   * API deployed there. A key that does not open for this deployment and its address (its row was
   * changed outside the platform) is never sent: it fails, as an error of the platform.
   */
  async target({
    projectId,
    environmentId,
  }: {
    projectId: string;
    environmentId: string;
  }): Promise<AdminTarget> {
    const [environment] = await this.db
      .select({ id: environmentsTable.id })
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.id, environmentId), eq(environmentsTable.projectId, projectId)),
      );
    if (!environment) {
      throw new NotFoundException("No such environment in this project");
    }
    const [row] = await this.db
      .select({
        id: deploymentsTable.id,
        url: deploymentsTable.url,
        adminKey: deploymentsTable.adminKey,
      })
      .from(deploymentsTable)
      .innerJoin(applicationsTable, eq(applicationsTable.id, deploymentsTable.applicationId))
      .where(
        and(
          eq(deploymentsTable.environmentId, environment.id),
          eq(applicationsTable.type, "api"),
          isNotNull(deploymentsTable.adminKey),
        ),
      )
      .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id))
      .limit(1);
    if (!row?.adminKey) {
      throw new NotFoundException("No API is deployed in this environment");
    }
    // The id as the row holds it: the one asked may be the same uuid written in capitals.
    const binding = { deploymentId: row.id, url: row.url };
    const key = this.vault.open(row.adminKey, binding);
    if (this.vault.outdated(row.adminKey)) {
      // Sealed before keys were bound to their deployment: bound now, unless changed meanwhile.
      await this.db
        .update(deploymentsTable)
        .set({ adminKey: this.vault.seal(key, binding) })
        .where(and(eq(deploymentsTable.id, row.id), eq(deploymentsTable.adminKey, row.adminKey)));
    }
    return { url: row.url, key };
  }
}
