import { primaryKey, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/**
 * A file changed in the editor and not committed yet (ADR 0019): one per branch and path, saved
 * as it is typed. A commit takes it into the repository, and it goes.
 */
export const draftsTable = snakeCase.table(
  "drafts",
  {
    projectId: uuid()
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    branch: text().notNull(),
    /** In the repository, with `/`. */
    path: text().notNull(),
    /** Its text; null: the file is deleted. */
    content: text(),
    /** The commit of the branch it was started from, or last merged with. */
    base: text().notNull(),
    /** The blob of the file at `base`; null: a new file. */
    baseSha: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.branch, table.path] })],
);
