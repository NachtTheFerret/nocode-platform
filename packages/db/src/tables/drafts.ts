import { jsonb, primaryKey, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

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
    /** Its text, or its bytes in base64 (`encoding`); null: the file is deleted. */
    content: text(),
    /**
     * How `content` holds the file: `utf-8`, its text, or `base64`, the bytes of a binary file (an
     * image replaced in the editor), which only the console's own views read.
     */
    encoding: text().$type<"utf-8" | "base64">().notNull().default("utf-8"),
    /** The commit of the branch it was started from, or last merged with. */
    base: text().notNull(),
    /** The blob of the file at `base`; null: a new file. */
    baseSha: text(),
    /**
     * Who typed its last save: an id each tab of the console makes for itself, for another one to
     * know the file is being edited elsewhere (the soft lock of ADR 0019). Null when it was written
     * by anything else (a merge, a move, a new element) or before the column.
     */
    savedBy: text(),
    /**
     * The columns the tool renamed in this file of a table, by their names in the database: the
     * answer to what drizzle-kit asks once it is committed. They go with the draft.
     */
    renames: jsonb().$type<{ table: string; from: string; to: string }[]>().notNull().default([]),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.branch, table.path] })],
);
