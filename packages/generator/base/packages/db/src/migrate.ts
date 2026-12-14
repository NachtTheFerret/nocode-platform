import { DrizzleQueryError, sql } from "drizzle-orm";
import { type MigrationConfig, readMigrationFiles } from "drizzle-orm/migrator";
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

/** What applying the migrations did, as the step of a deploy says it. */
export interface MigrationRun {
  ok: boolean;
  /** Plain lines, not pino's: a person reads them in the step of the deploy. */
  lines: string[];
}

/** The most of a statement a failure quotes: a migration may insert many rows in one. */
const STATEMENT = 1000;

/** The names of the migrations applied, oldest first: none before the first ever applied. */
async function appliedNames(db: Db, config: MigrationConfig) {
  const schema = config.migrationsSchema ?? "drizzle";
  const table = config.migrationsTable ?? "__drizzle_migrations";
  const { rows } = await db.execute<{ found: string | null }>(
    sql`select to_regclass(quote_ident(${schema}) || '.' || quote_ident(${table}))::text as found`,
  );
  if (!rows[0]?.found) return [];
  const applied = await db.execute<{ name: string | null }>(
    sql`select name from ${sql.identifier(schema)}.${sql.identifier(table)} order by id`,
  );
  return applied.rows.map((row) => row.name ?? "(unnamed)");
}

/**
 * Applies the migrations as `migrateExclusively` does, and says what it did: the ones it applied,
 * or the migration that failed, what Postgres said, and its statement. A deploy runs it before it
 * stops the version running (test of 2026-12-14, J33): drizzle applies them in one transaction,
 * so a failure leaves the database as that version knows it.
 */
export async function applyMigrations(db: Db, config: MigrationConfig): Promise<MigrationRun> {
  let before: string[] = [];
  try {
    before = await appliedNames(db, config);
    await migrateExclusively(db, config);
  } catch (error) {
    return { ok: false, lines: failureLines(error, config, before.length) };
  }
  const applied = (await appliedNames(db, config)).slice(before.length);
  if (applied.length === 0) {
    return { ok: true, lines: [`No migration to apply: ${before.length} already applied`] };
  }
  return {
    ok: true,
    lines: [
      `Applied ${applied.length} ${applied.length === 1 ? "migration" : "migrations"}:`,
      ...applied.map((name) => `  ${name}`),
    ],
  };
}

/** The migration not applied yet that holds a statement: the first one, as drizzle runs them. */
function migrationOf(statement: string, config: MigrationConfig, applied: number) {
  try {
    return readMigrationFiles(config)
      .slice(applied)
      .find((migration) => migration.sql.some((part) => part.trim() === statement))?.name;
  } catch {
    // The folder read again for its names only: the failure says the rest.
    return undefined;
  }
}

function failureLines(error: unknown, config: MigrationConfig, applied: number): string[] {
  const query = error instanceof DrizzleQueryError ? error : undefined;
  const said = (query?.cause ?? {}) as { message?: string; detail?: string; hint?: string };
  const statement = query?.query.trim();
  const name = statement === undefined ? undefined : migrationOf(statement, config, applied);
  // Not a statement of a migration: Postgres out of reach, the list of those applied unread.
  if (statement === undefined || name === undefined) {
    return [`The migrations cannot be applied: ${said.message ?? (error as Error).message}`];
  }
  return [
    `Migration ${name} failed: ${said.message ?? (error as Error).message}`,
    ...(said.detail ? [`Detail: ${said.detail}`] : []),
    ...(said.hint ? [`Hint: ${said.hint}`] : []),
    `Statement: ${statement.length > STATEMENT ? `${statement.slice(0, STATEMENT)}…` : statement}`,
    "None of the migrations to apply was applied: they run in one transaction.",
  ];
}
