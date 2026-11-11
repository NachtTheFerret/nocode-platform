import { randomUUIDv7 } from "node:crypto";

import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { type Db, environmentsTable, projectsTable } from "@repo/db";
import type { Environment, Project } from "@repo/schemas";
import { and, asc, eq } from "drizzle-orm";

import { DB } from "#src/database";
import type { AdminTarget } from "#src/projects/admin-client";
import { KeyVault } from "#src/projects/key-vault";

type EnvironmentRow = typeof environmentsTable.$inferSelect;

/** An environment as the platform shows it: never its key, sealed or not. */
function environmentOf(row: EnvironmentRow): Environment {
  return { id: row.id, name: row.name, url: row.url, createdAt: row.createdAt.toISOString() };
}

/** The code of the error Postgres refused a statement with, under the error of Drizzle. */
function pgCode(error: unknown) {
  return (error as { cause?: { code?: string } }).cause?.code;
}

/** Postgres refuses a row that a unique index already has. */
const UNIQUE_VIOLATION = "23505";
/** Postgres refuses a row whose parent is not there. */
const FOREIGN_KEY_VIOLATION = "23503";

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KeyVault) private readonly vault: KeyVault,
  ) {}

  async list(): Promise<Project[]> {
    const [projects, environments] = await Promise.all([
      this.db.select().from(projectsTable).orderBy(asc(projectsTable.name), asc(projectsTable.id)),
      this.db
        .select()
        .from(environmentsTable)
        .orderBy(asc(environmentsTable.createdAt), asc(environmentsTable.id)),
    ]);
    const byProject = Map.groupBy(environments, (environment) => environment.projectId);
    return projects.map((project) => ({
      id: project.id,
      name: project.name,
      createdAt: project.createdAt.toISOString(),
      environments: (byProject.get(project.id) ?? []).map(environmentOf),
    }));
  }

  async create(name: string): Promise<Project> {
    const [project] = await this.db.insert(projectsTable).values({ name }).returning();
    return { id: project!.id, name, createdAt: project!.createdAt.toISOString(), environments: [] };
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

  async addEnvironment(
    projectId: string,
    environment: { name: string; url: string; key: string },
  ): Promise<Environment> {
    // Made here, not by Postgres: the key is sealed for this id before the row exists.
    const id = randomUUIDv7();
    try {
      const [row] = await this.db
        .insert(environmentsTable)
        .values({
          id,
          projectId,
          name: environment.name,
          url: environment.url,
          adminKey: this.vault.seal(environment.key, { environmentId: id, url: environment.url }),
        })
        .returning();
      return environmentOf(row!);
    } catch (error) {
      // The constraints answer, in the statement itself: a project removed meanwhile is a 404.
      if (pgCode(error) === UNIQUE_VIOLATION) {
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
   * Where to call the admin API of an environment, with its key opened for the call. A key that
   * does not open for this environment and its address (its row was changed outside the
   * platform) is never sent: it fails, as an error of the platform.
   */
  async target({
    projectId,
    environmentId,
  }: {
    projectId: string;
    environmentId: string;
  }): Promise<AdminTarget> {
    const [row] = await this.db
      .select({
        id: environmentsTable.id,
        url: environmentsTable.url,
        adminKey: environmentsTable.adminKey,
      })
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.id, environmentId), eq(environmentsTable.projectId, projectId)),
      );
    if (!row) {
      throw new NotFoundException("No such environment in this project");
    }
    // The id as the row holds it: the one asked may be the same uuid written in capitals.
    const binding = { environmentId: row.id, url: row.url };
    const key = this.vault.open(row.adminKey, binding);
    if (this.vault.outdated(row.adminKey)) {
      // Sealed before keys were bound to their environment: bound now, unless changed meanwhile.
      await this.db
        .update(environmentsTable)
        .set({ adminKey: this.vault.seal(key, binding) })
        .where(and(eq(environmentsTable.id, row.id), eq(environmentsTable.adminKey, row.adminKey)));
    }
    return { url: row.url, key };
  }
}
