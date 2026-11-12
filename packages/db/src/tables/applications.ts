import { sql } from "drizzle-orm";
import { snakeCase, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/** What an application of a project is: an API, which serves an admin API, or a web app. */
export const APPLICATION_TYPES = ["api", "web"] as const;

/**
 * An application of a project, declared by hand until the platform reads the definition. Each
 * environment deploys it at an address of its own, or not at all (`deploymentsTable`).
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
    /** Its id in the definition (`apps/<id>.json`), what its admin API says it is. Fixed. */
    slug: text().notNull(),
    name: text().notNull(),
    /** Fixed once created. */
    type: text({ enum: APPLICATION_TYPES }).notNull(),
    /** The group it is filed in, in its project (« Paiement », « Logistique »); none: on its own. */
    group: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex().on(table.projectId, table.slug),
    uniqueIndex().on(table.projectId, table.name),
    // What the deployments point to, with their project: never an app of another project.
    uniqueIndex().on(table.projectId, table.id),
  ],
);
