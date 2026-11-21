import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { type Db, projectsTable, savedViewsTable } from "@repo/db";
import {
  MAX_SAVED_VIEWS,
  type newSavedViewSchema,
  type SavedView,
  type saveViewSchema,
} from "@repo/schemas";
import { and, asc, count, eq } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import { isUniqueViolation } from "#src/postgres-errors";

/** The unique index of the names of the views of a project, which drizzle-kit names. */
const VIEW_NAME = "saved_views_project_id_name_index";

function viewOf(row: typeof savedViewsTable.$inferSelect): SavedView {
  return {
    id: row.id,
    name: row.name,
    query: row.query as SavedView["query"],
    createdAt: row.createdAt.toISOString(),
  };
}

/** A name another view of the project has: 409. */
function conflictOf(error: unknown, name: string | undefined) {
  return isUniqueViolation(error, VIEW_NAME)
    ? new ConflictException(`The project has a view named ${name ?? "so"}`)
    : undefined;
}

/**
 * The views of the runs of each project (ADR 0018): a name and the conditions of the runs page,
 * in the order they were saved. Fifty at most by project.
 */
@Injectable()
export class ViewsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async exists(projectId: string) {
    const [project] = await this.db
      .select({ id: projectsTable.id })
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId));
    if (!project) {
      throw new NotFoundException("No such project");
    }
  }

  async list(projectId: string) {
    await this.exists(projectId);
    const rows = await this.db
      .select()
      .from(savedViewsTable)
      .where(eq(savedViewsTable.projectId, projectId))
      .orderBy(asc(savedViewsTable.createdAt), asc(savedViewsTable.id));
    return { views: rows.map(viewOf) };
  }

  async add(projectId: string, body: z.output<typeof newSavedViewSchema>) {
    try {
      return await this.db.transaction(async (tx) => {
        // The project, locked: two views saved at once count each other.
        const [project] = await tx
          .select({ id: projectsTable.id })
          .from(projectsTable)
          .where(eq(projectsTable.id, projectId))
          .for("update");
        if (!project) {
          throw new NotFoundException("No such project");
        }
        const [{ views } = { views: 0 }] = await tx
          .select({ views: count() })
          .from(savedViewsTable)
          .where(eq(savedViewsTable.projectId, projectId));
        if (views >= MAX_SAVED_VIEWS) {
          throw new BadRequestException(`A project keeps ${MAX_SAVED_VIEWS} views at most`);
        }
        const [row] = await tx
          .insert(savedViewsTable)
          .values({ projectId, name: body.name, query: body.query })
          .returning();
        return viewOf(row!);
      });
    } catch (error) {
      throw conflictOf(error, body.name) ?? error;
    }
  }

  async save(projectId: string, viewId: string, body: z.output<typeof saveViewSchema>) {
    try {
      const [row] = await this.db
        .update(savedViewsTable)
        .set({
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.query === undefined ? {} : { query: body.query }),
        })
        .where(and(eq(savedViewsTable.id, viewId), eq(savedViewsTable.projectId, projectId)))
        .returning();
      if (!row) {
        throw new NotFoundException("No such view in this project");
      }
      return viewOf(row);
    } catch (error) {
      throw conflictOf(error, body.name) ?? error;
    }
  }

  async remove(projectId: string, viewId: string) {
    const removed = await this.db
      .delete(savedViewsTable)
      .where(and(eq(savedViewsTable.id, viewId), eq(savedViewsTable.projectId, projectId)))
      .returning({ id: savedViewsTable.id });
    if (removed.length === 0) {
      throw new NotFoundException("No such view in this project");
    }
  }
}
