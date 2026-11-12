import { sql } from "drizzle-orm";
import { jsonb, snakeCase, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/**
 * A list of runs a viewer named, by project (ADR 0018): the conditions of the query of the runs
 * page, as its address keeps them. Valid in every environment of the project; shared by everyone
 * until there are accounts.
 */
export const savedViewsTable = snakeCase.table(
  "saved_views",
  {
    id: uuid()
      .primaryKey()
      .default(sql`uuidv7()`),
    projectId: uuid()
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** The parameters of the runs page: `status`, `workflow`, `since`… */
    query: jsonb().$type<Record<string, string | number>>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex().on(table.projectId, table.name)],
);
