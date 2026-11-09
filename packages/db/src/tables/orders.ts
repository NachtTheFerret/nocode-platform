import { sql } from "drizzle-orm";
import { integer, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { products } from "./products";

export const orders = snakeCase.table("orders", {
  id: uuid()
    .primaryKey()
    .default(sql`uuidv7()`),
  productId: uuid()
    .notNull()
    .references(() => products.id),
  quantity: integer().notNull(),
  /** `pending` until the workflow that fulfils it decides. */
  status: text({ enum: ["pending", "confirmed", "rejected"] })
    .notNull()
    .default("pending"),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
