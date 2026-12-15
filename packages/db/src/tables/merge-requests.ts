import { sql } from "drizzle-orm";
import { check, integer, snakeCase, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/**
 * A merge request the tool keeps itself (ADR 0029): one of a project without a remote, or whose
 * remote is a git server with none. With a host that has them, the host's are the only ones, and
 * none is kept here.
 */
export const mergeRequestsTable = snakeCase.table(
  "merge_requests",
  {
    id: uuid()
      .primaryKey()
      .default(sql`uuidv7()`),
    projectId: uuid()
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    /** Its number in its project, from 1: what the console names it by, `!3`. */
    number: integer().notNull(),
    title: text().notNull(),
    /** The branch it brings, and the one it brings it into: names, which may be gone since. */
    source: text().notNull(),
    target: text().notNull(),
    /** `open`, then `merged` or `closed`. */
    state: text().notNull().default("open"),
    /** Who opened it, as the commits of the tool are signed: the settings of the console. */
    authorName: text().notNull(),
    authorEmail: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    mergedAt: timestamp({ withTimezone: true }),
    closedAt: timestamp({ withTimezone: true }),
    /** Who merged it: the author of its merge commit, and of a fast-forward too, which has none. */
    mergedByName: text(),
    mergedByEmail: text(),
    /** The commit the merge left its target at: its merge commit, or the source's. */
    mergeCommit: text(),
    /** How it moved its target: `fast_forward`, `merge_commit`, or `created` an absent one. */
    mergeMethod: text(),
    /**
     * The commits its branches were at when it merged: what it brought is read between them, once
     * both moved on. A null target was absent; a null source, merged before they were kept.
     */
    mergedSource: text(),
    mergedTarget: text(),
  },
  (table) => [
    uniqueIndex().on(table.projectId, table.number),
    // Named by hand: the API tells this refusal apart. A promotion opens the request there.
    uniqueIndex("merge_requests_open_pair_index")
      .on(table.projectId, table.source, table.target)
      .where(sql`${table.state} = 'open'`),
    check("merge_requests_state_check", sql`${table.state} in ('open', 'merged', 'closed')`),
  ],
);
