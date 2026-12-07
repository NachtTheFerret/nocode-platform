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
    /** Its icon and its colour in the console, by their names there; none by default. */
    icon: text(),
    color: text(),
    /** What it is for, in a sentence or two, on its card; empty by default. */
    description: text().notNull().default(""),
    /** Words to find it by on the home page, in the order given; none by default. */
    tags: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The group of the home page it is filed in (« Clients », « Interne »); none: on its own. */
    group: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex().on(table.slug)],
);
