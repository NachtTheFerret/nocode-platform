import { primaryKey, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/**
 * A workflow whose runs the statistics of the console leave out, by project (ADR 0022,
 * « Masquer des statistiques »): a filter of the display, in every environment of the project,
 * that changes nothing in the project's API. Shared by everyone until there are accounts.
 */
export const hiddenStatsTable = snakeCase.table(
  "hidden_stats",
  {
    projectId: uuid()
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    /** Its slug, as the description of an API gives it. */
    workflow: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.workflow] })],
);
