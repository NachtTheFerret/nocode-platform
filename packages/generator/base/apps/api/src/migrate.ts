// `node dist/migrate.js`: applies the migrations of the project, says what it did, then stops. A
// deploy runs it as a step of its own, before it stops the version running: the step shows what
// failed, and a migration that fails stops nothing (Dev, test of 2026-12-14, J33). The server
// still migrates at its start, for a deploy without this step: it then finds them applied.
import { join } from "node:path";

import { applyMigrations, createDb, dbEnv } from "@repo/db";

const db = createDb(dbEnv().DATABASE_URL);
try {
  // The build copies the migrations of @repo/db next to the bundle, as for the server.
  const run = await applyMigrations(db, {
    migrationsFolder: join(import.meta.dirname, "migrations"),
  });
  (run.ok ? process.stdout : process.stderr).write(`${run.lines.join("\n")}\n`);
  if (!run.ok) process.exitCode = 1;
} finally {
  await db.$client.end();
}
