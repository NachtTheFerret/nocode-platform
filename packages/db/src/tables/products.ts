import { sql } from "drizzle-orm";
import { integer, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** What can be ordered. */
export const products = snakeCase.table("products", {
  id: uuid()
    .primaryKey()
    .default(sql`uuidv7()`),
  name: text().notNull(),
  /** What is left: taken by the workflow that fulfils an order. */
  stock: integer().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
