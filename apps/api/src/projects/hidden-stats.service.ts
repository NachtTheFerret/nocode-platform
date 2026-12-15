import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { type Db, hiddenStatsTable, projectsTable } from "@repo/db";
import { type HiddenStats, MAX_HIDDEN_STATS } from "@repo/schemas";
import { and, asc, count, eq } from "drizzle-orm";

import { DB } from "#src/database";

/**
 * The workflows a project leaves out of the statistics of its console (ADR 0022): a filter of
 * the display, kept by the tool, which the API of the project never hears of.
 */
@Injectable()
export class HiddenStatsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async list(projectId: string): Promise<HiddenStats> {
    const [project] = await this.db
      .select({ id: projectsTable.id })
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId));
    if (!project) {
      throw new NotFoundException("No such project");
    }
    const rows = await this.db
      .select({ workflow: hiddenStatsTable.workflow })
      .from(hiddenStatsTable)
      .where(eq(hiddenStatsTable.projectId, projectId))
      .orderBy(asc(hiddenStatsTable.workflow));
    return { workflows: rows.map((row) => row.workflow) };
  }

  /** Hidden once, however many times it is asked: two tabs may ask it together. */
  async hide(projectId: string, workflow: string): Promise<HiddenStats> {
    await this.db.transaction(async (tx) => {
      // The project, locked: two workflows hidden at once count each other.
      const [project] = await tx
        .select({ id: projectsTable.id })
        .from(projectsTable)
        .where(eq(projectsTable.id, projectId))
        .for("update");
      if (!project) {
        throw new NotFoundException("No such project");
      }
      const [{ hidden } = { hidden: 0 }] = await tx
        .select({ hidden: count() })
        .from(hiddenStatsTable)
        .where(eq(hiddenStatsTable.projectId, projectId));
      const [already] = await tx
        .select({ workflow: hiddenStatsTable.workflow })
        .from(hiddenStatsTable)
        .where(
          and(eq(hiddenStatsTable.projectId, projectId), eq(hiddenStatsTable.workflow, workflow)),
        );
      if (already) {
        return;
      }
      if (hidden >= MAX_HIDDEN_STATS) {
        throw new BadRequestException(
          `The project hides ${MAX_HIDDEN_STATS} workflows from its statistics already`,
        );
      }
      await tx.insert(hiddenStatsTable).values({ projectId, workflow });
    });
    return this.list(projectId);
  }

  /** Shown again; nothing to do for one that was not hidden. */
  async show(projectId: string, workflow: string): Promise<HiddenStats> {
    await this.db
      .delete(hiddenStatsTable)
      .where(
        and(eq(hiddenStatsTable.projectId, projectId), eq(hiddenStatsTable.workflow, workflow)),
      );
    return this.list(projectId);
  }
}
