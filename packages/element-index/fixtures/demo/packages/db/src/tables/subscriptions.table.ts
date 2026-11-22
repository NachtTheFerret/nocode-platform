import { sql } from "drizzle-orm";
import { integer, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Abonnements */
export const subscriptionsTable = snakeCase.table("subscriptions", {
  id: uuid()
    .primaryKey()
    .default(sql`uuidv7()`),
  customer_email: text().notNull(),
  plan: text({ enum: ["monthly", "yearly"] }).notNull(),
  price_cents: integer().notNull(),
  status: text({ enum: ["active", "past_due", "cancelled"] })
    .notNull()
    .default("active"),
  renews_at: timestamp({ withTimezone: true }).notNull(),
  failed_attempts: integer().notNull().default(0),
});
