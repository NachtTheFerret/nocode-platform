import { sql } from "drizzle-orm";
import { snakeCase, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/** A project of a user: the monorepo the platform generates, wherever it runs. */
export const projectsTable = snakeCase.table(
  "projects",
  {
    id: uuid()
      .primaryKey()
      .default(sql`uuidv7()`),
    /** In the addresses of the console: chosen at creation, fixed afterwards. */
    slug: text().notNull(),
    name: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex().on(table.slug)],
);
