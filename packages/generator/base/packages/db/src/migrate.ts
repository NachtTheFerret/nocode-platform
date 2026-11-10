import type { MigrationConfig } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import type { Db } from "./client";

/** Any number, as long as it stays the same: it names the lock of the migrations. */
const MIGRATIONS_LOCK = 4_729_003;

/**
 * Applies the migrations, one process at a time. The apps of the project, and the instances of
 * each, start together: two that migrated at once would both create the same tables, and one of
 * them would fail. The next one finds the migrations applied, and does nothing.
 */
export async function migrateExclusively(db: Db, config: MigrationConfig) {
  const client = await db.$client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [MIGRATIONS_LOCK]);
    await migrate(db, config);
  } finally {
    // Destroyed, not given back: the end of its session releases the lock, whatever happened.
    client.release(true);
  }
}
