import { jsonb, snakeCase, timestamp, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/** Where a box of the Flux sits, in pixels of the canvas at 100 %. */
export interface FluxPosition {
  x: number;
  y: number;
}

/**
 * Where the viewer put the boxes of the Flux of a project: one layout for all its environments,
 * so that a box does not move from one to the other.
 */
export const fluxLayoutsTable = snakeCase.table("flux_layouts", {
  projectId: uuid()
    .primaryKey()
    .references(() => projectsTable.id, { onDelete: "cascade" }),
  /** By box: `app:<application id>`, or `database`. */
  boxes: jsonb().$type<Record<string, FluxPosition>>().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
