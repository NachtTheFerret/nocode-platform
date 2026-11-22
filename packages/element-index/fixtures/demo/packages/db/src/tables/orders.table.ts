import { sql } from "drizzle-orm";
import { integer, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Commandes */
export const ordersTable = snakeCase.table("orders", {
  id: uuid()
    .primaryKey()
    .default(sql`uuidv7()`),
  customer_email: text().notNull(),
  status: text({
    enum: ["pending", "review", "paid", "shipped", "delivered", "cancelled", "refunded"],
  })
    .notNull()
    .default("pending"),
  total_cents: integer().notNull(),
  payment_id: text(),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
