import { sql } from "drizzle-orm";
import {
  foreignKey,
  jsonb,
  snakeCase,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { applicationsTable } from "./applications";
import { environmentsTable } from "./environments";

/**
 * An application in an environment: where the platform reaches it, and for an API, its key. No
 * row: the environment does not deploy it.
 */
export const deploymentsTable = snakeCase.table(
  "deployments",
  {
    /** Made by the platform before the row: the key is sealed for this id. */
    id: uuid()
      .primaryKey()
      .default(sql`uuidv7()`),
    projectId: uuid().notNull(),
    environmentId: uuid().notNull(),
    applicationId: uuid().notNull(),
    /** For an API, its address without /admin/v1; for a web app, the address of the site. */
    url: text().notNull(),
    /**
     * The ADMIN_API_KEY of an API, sealed with ENVIRONMENT_KEYS_SECRET (AES-256-GCM): a copy of
     * the database gives no key. Opened only to call the API, never sent to a browser. None for a
     * web app.
     */
    adminKey: text(),
    /** When its key was given or replaced. */
    keySetAt: timestamp({ withTimezone: true }),
    /** The last description its admin API gave (`GET /admin/v1/app`): never a run. */
    plan: jsonb(),
    planReadAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex().on(table.environmentId, table.applicationId),
    // With the project on both sides: an environment never deploys the app of another project.
    // Named by hand: the generated names are over the 63 characters of Postgres.
    foreignKey({
      name: "deployments_environment_fkey",
      columns: [table.projectId, table.environmentId],
      foreignColumns: [environmentsTable.projectId, environmentsTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "deployments_application_fkey",
      columns: [table.projectId, table.applicationId],
      foreignColumns: [applicationsTable.projectId, applicationsTable.id],
    }).onDelete("cascade"),
  ],
);
