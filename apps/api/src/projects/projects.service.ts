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

/** Postgres refuses a row that a unique index already has. */
function isUniqueViolation(error: unknown) {
  return (error as { cause?: { code?: string } }).cause?.code === "23505";
}

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KeyVault) private readonly vault: KeyVault,
  ) {}

  async list(): Promise<Project[]> {
    const [projects, environments] = await Promise.all([
      this.db.select().from(projectsTable).orderBy(asc(projectsTable.name), asc(projectsTable.id)),
      this.db.select().from(environmentsTable).orderBy(asc(environmentsTable.createdAt)),
    ]);
    return projects.map((project) => ({
      id: project.id,
      name: project.name,
      createdAt: project.createdAt.toISOString(),
      environments: environments
        .filter((environment) => environment.projectId === project.id)
        .map(environmentOf),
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
    await this.project(projectId);
    try {
      const [row] = await this.db
        .insert(environmentsTable)
        .values({
          projectId,
          name: environment.name,
          url: environment.url,
          adminKey: this.vault.seal(environment.key),
        })
        .returning();
      return environmentOf(row!);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(`The project has an environment named ${environment.name}`);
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

  /** Where to call the admin API of an environment, with its key opened for the call. */
  async target(projectId: string, environmentId: string): Promise<AdminTarget> {
    const [row] = await this.db
      .select()
      .from(environmentsTable)
      .where(
        and(eq(environmentsTable.id, environmentId), eq(environmentsTable.projectId, projectId)),
      );
    if (!row) {
      throw new NotFoundException("No such environment in this project");
    }
    return { url: row.url, key: this.vault.open(row.adminKey) };
  }

  private async project(projectId: string) {
    const [project] = await this.db
      .select({ id: projectsTable.id })
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId));
    if (!project) {
      throw new NotFoundException("No such project");
    }
  }
}
