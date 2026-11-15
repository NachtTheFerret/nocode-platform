import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";

/** The database as the seed writes in it: the transaction of the reset. */
export type SeedDb = PgAsyncDatabase<NodePgQueryResultHKT>;

/**
 * The test data of the project: what « Réinitialiser la base » of the test mode writes in the
 * database of development once it is emptied. Write it here, with the tables of `schema.ts`:
 * `await db.insert(productsTable).values([...])`. Empty, the base starts empty.
 */
export async function seed(_db: SeedDb): Promise<void> {}
