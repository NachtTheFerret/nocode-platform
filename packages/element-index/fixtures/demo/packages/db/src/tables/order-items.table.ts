import { sql } from "drizzle-orm";
import { type AnyPgColumn, integer, snakeCase, uuid } from "drizzle-orm/pg-core";

import { ordersTable } from "./orders.table";
import { productsTable } from "./products.table";

/** Lignes de commande */
export const orderItemsTable = snakeCase.table("order_items", {
  id: uuid()
    .primaryKey()
    .default(sql`uuidv7()`),
  order_id: uuid()
    .notNull()
    .references((): AnyPgColumn => ordersTable.id),
  product_id: uuid()
    .notNull()
    .references((): AnyPgColumn => productsTable.id),
  quantity: integer().notNull(),
  unit_price_cents: integer().notNull(),
});
