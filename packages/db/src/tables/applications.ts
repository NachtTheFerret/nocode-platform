import { APPLICATION_FAMILIES } from "@repo/app-kinds";
import { sql } from "drizzle-orm";
import { boolean, snakeCase, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/** What an application of a project is: its family, an API or a web app (ADR 0032). */
export const APPLICATION_TYPES = APPLICATION_FAMILIES;

/**
 * An application of a project: a folder `apps/<slug>` of the default branch of its repository,
 * which the platform reads (ADR 0020), with what the code does not say: its name in the console and
 * its group. Each environment deploys it at an address of its own, or not at all
 * (`deploymentsTable`). A folder gone from the branch leaves its row, and its addresses and keys,
 * until it is deleted in the settings.
 */
export const applicationsTable = snakeCase.table(
  "applications",
  {
    id: uuid()
      .primaryKey()
      .default(sql`uuidv7()`),
    projectId: uuid()
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    /** Its folder in `apps/`, what its admin API says it is. Fixed. */
    slug: text().notNull(),
    name: text().notNull(),
    /** Fixed once created. */
    type: text({ enum: APPLICATION_TYPES }).notNull(),
    /** The group it is filed in, in its project (« Paiement », « Logistique »); none: on its own. */
    group: text(),
    /**
     * Since when the default branch has no folder for it, as the platform last read it; null while
     * it has one.
     */
    missingSince: timestamp({ withTimezone: true }),
    /**
     * Made in the console (« Nouvelle application »), its folder never yet read on the default
     * branch: its files are drafts, or on another branch. Said « À venir » rather than missing;
     * its `missingSince` is when it was made. The first read of its folder ends it.
     */
    upcoming: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex().on(table.projectId, table.slug),
    uniqueIndex().on(table.projectId, table.name),
    // What the deployments point to, with their project: never an app of another project.
    uniqueIndex().on(table.projectId, table.id),
  ],
);
