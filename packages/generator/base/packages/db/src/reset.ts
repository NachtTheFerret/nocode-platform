import { sql } from "drizzle-orm";

import { seed, type SeedDb } from "./seed";

// piece:engine
/**
 * The test mode's « Réinitialiser la base », in development only: empties every table of the
 * project and the runs, steps and emissions of the engine, but not what the code declares
 * (workflows, versions, events), then writes the test data of `seed`. In one transaction: a seed
 * that fails leaves the database as it was.
 */
// end piece:engine
// piece:!engine
/**
 * The test mode's « Réinitialiser la base », in development only: empties every table of the
 * project, then writes the test data of `seed`. In one transaction: a seed that fails leaves the
 * database as it was.
 */
// end piece:!engine
export async function resetDatabase(db: SeedDb) {
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ name: string }>(
      sql`select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname = 'public'`,
    );
    // piece:engine
    const tables = [...rows.map((row) => row.name), "wf.steps", "wf.runs", "wf.event_occurrences"];
    // end piece:engine
    // piece:!engine
    const tables = rows.map((row) => row.name);
    // A project whose tables are all gone has nothing to empty.
    if (tables.length > 0)
      // end piece:!engine
      await tx.execute(sql.raw(`truncate ${tables.join(", ")} restart identity cascade`));
    await seed(tx);
  });
}
