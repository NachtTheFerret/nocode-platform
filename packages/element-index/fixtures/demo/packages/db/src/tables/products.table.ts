import { sql } from "drizzle-orm";
import { integer, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Produits du catalogue */
export const productsTable = snakeCase.table("products", {
  id: uuid()
    .primaryKey()
    .default(sql`uuidv7()`),
  sku: text().notNull().unique(),
  name: text().notNull(),
  price_cents: integer().notNull(),
  stock: integer().notNull().default(0),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
