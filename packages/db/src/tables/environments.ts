import { sql } from "drizzle-orm";
import { boolean, check, snakeCase, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/**
 * Where a project runs: on the machine of its developer, on a server. Each application of the
 * project is deployed there at an address of its own, or not at all (`deploymentsTable`).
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
    /** In the addresses of the console, within its project: chosen at creation, fixed afterwards. */
    slug: text().notNull(),
    name: text().notNull(),
    /** Its icon and its colour in the console, by their names there; none by default. */
    icon: text(),
    color: text(),
    /** The branch of the repository it runs (ADR 0020): `dev` for Local and Dev; none until set. */
    branch: text(),
    /**
     * Its branch opens read only in the editor, and takes no draft nor commit from the tool:
     * Staging and Production, once GitHub or GitLab rules do not stand in.
     */
    protected: boolean().notNull().default(false),
    /**
     * Dev (ADR 0020): the executor builds its branch and runs each API of the project at each
     * commit; their addresses and keys are the tool's own. One per project at most.
     */
    deployedByTool: boolean().notNull().default(false),
    /**
     * Local (ADR 0020): the project on the machine of its developer, which the browser reads with
     * a key it keeps; the platform keeps its addresses, never a key, and never calls them. One
     * per project at most.
     */
    readByBrowser: boolean().notNull().default(false),
    /**
     * The ADMIN_API_KEY its APIs share (ADR 0022), sealed with ENVIRONMENT_KEYS_SECRET for this
     * environment and the addresses of `keyUrls`: it goes to those addresses only, and a copy of
     * the database gives no key. None for Local, whose key stays in the browser.
     */
    adminKey: text(),
    /** When its key was given or replaced. */
    keySetAt: timestamp({ withTimezone: true }),
    /**
     * The addresses its key may go to, sealed with it: those of its APIs when the key was given,
     * or when one left. A new address needs the key again.
     */
    keyUrls: text().array().notNull().default([]),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex().on(table.projectId, table.name),
    // Named by hand: the API tells this refusal apart.
    uniqueIndex("environments_deployed_by_tool_index")
      .on(table.projectId)
      .where(sql`${table.deployedByTool}`),
    uniqueIndex("environments_read_by_browser_index")
      .on(table.projectId)
      .where(sql`${table.readByBrowser}`),
    check(
      "environments_deployed_or_read_check",
      sql`not (${table.deployedByTool} and ${table.readByBrowser})`,
    ),
    uniqueIndex().on(table.projectId, table.slug),
    // What the deployments point to, with their project: never an environment of another project.
    uniqueIndex().on(table.projectId, table.id),
  ],
);
