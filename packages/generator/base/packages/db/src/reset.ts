import { sql } from "drizzle-orm";

import { seed, type SeedDb } from "./seed";

/**
 * The test mode's « Réinitialiser la base », in development only: empties every table of the
 * project and the runs, steps and emissions of the engine, but not what the code declares
 * (workflows, versions, events), then writes the test data of `seed`. In one transaction: a seed
 * that fails leaves the database as it was.
 */
export async function resetDatabase(db: SeedDb) {
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ name: string }>(
      sql`select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname = 'public'`,
    );
    const tables = [...rows.map((row) => row.name), "wf.steps", "wf.runs", "wf.event_occurrences"];
    await tx.execute(sql.raw(`truncate ${tables.join(", ")} restart identity cascade`));
    await seed(tx);
  });
}
