import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";

import { relations } from "./relations";

/** Where a pool reports a connection that Postgres closed; Nest's Logger is one. */
export interface PoolLogger {
  warn(context: object, message: string): void;
}

export function createDb(url: string, logger?: PoolLogger) {
  // A query fails within seconds when no connection comes: a server that never answers (the
  // system would give up after two minutes on Linux), or a pool whose ten stay busy.
  const db = drizzle({
    connection: { connectionString: url, connectionTimeoutMillis: 5000 },
    relations,
  });
  // Postgres closing an idle connection (a restart): without a listener, the process stops.
  db.$client.on("error", (error) => {
    logger?.warn({ err: error }, "Postgres closed a connection of the pool");
  });
  return db;
}

export type Db = ReturnType<typeof createDb>;

/** Fails when the database cannot be reached: for health checks. */
export async function pingDb(db: Db) {
  await db.execute(sql`select 1`);
}
