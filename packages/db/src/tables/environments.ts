import { sql } from "drizzle-orm";
import { snakeCase, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/**
 * Where a project runs: on the machine of its developer, on a server. The platform reads its runs
 * through its admin API, at `url`, with its key.
 */
export const environmentsTable = snakeCase.table(
  "environments",
  {
    id: uuid()
      .primaryKey()
      .default(sql`uuidv7()`),
    projectId: uuid()
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** The address of one of its APIs, without /admin/v1. */
    url: text().notNull(),
    /**
     * Its ADMIN_API_KEY, sealed with ENVIRONMENT_KEYS_SECRET (AES-256-GCM): a copy of the
     * database gives no key. Opened only to call the environment, never sent to a browser.
     */
    adminKey: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex().on(table.projectId, table.name)],
);
