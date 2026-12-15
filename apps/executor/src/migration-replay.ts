import type pg from "pg";

import type { DevBackends } from "#src/dev-backends";

// What merging two branches does to the migrations of a project (ADR 0029, K29): git merges two
// folders that never conflict, and the first deploy says that both add the same column. Replayed
// before the merge, on an empty database of the Postgres of Dev.

export interface Migration {
  /** Its `migration.sql`, from the root of the repository. */
  path: string;
  /** Null when it was not read: too large, or not text. */
  sql: string | null;
}

/** What the replay found: `@repo/schemas` gives the API and the console the same. */
export type MigrationCheck =
  /** The merge brings no migration. */
  | { state: "none" }
  | { state: "passed" }
  /**
   * A migration fails: on a database of the target (`target`), or only on a new one (`new`), where
   * the dates of their names order them all.
   */
  | { state: "failed"; on: "target" | "new"; path: string; message: string }
  /** Not told: the target's own do not replay, one was not read, or they take too long. */
  | { state: "unknown"; path: string; message: string };

/** What drizzle-kit puts between two statements, and drizzle splits on. */
const BREAKPOINT = "--> statement-breakpoint";

/** The longest the replay of one sequence of migrations may take, in milliseconds. */
const TIMEOUT_MS = 60_000;

/**
 * What is left beyond that to a statement that escaped its time, by ending the transaction it is
 * set in: the database then goes under it.
 */
const GRACE_MS = 2_000;

/** The longest message given: Postgres may quote a value of the migration. */
const MESSAGE = 500;

/** Postgres ended the statement, or the session, for its time: no fault of the migration. */
const STOPPED = new Set(["57014", "25P03", "57P01"]);

interface Failure {
  path: string;
  message: string;
  stopped: boolean;
}

/** Applies groups of migrations, each in one transaction, until one fails. */
async function apply(client: pg.Client, groups: Migration[][], deadline: number) {
  for (const group of groups) {
    await client.query("BEGIN");
    for (const migration of group) {
      for (const statement of (migration.sql ?? "").split(BREAKPOINT)) {
        const left = deadline - Date.now();
        const failed = (message: string, stopped: boolean): Failure => ({
          path: migration.path,
          message: message.slice(0, MESSAGE),
          stopped,
        });
        if (left <= 0) return failed("The migrations take too long to replay", true);
        try {
          await client.query(`SET LOCAL statement_timeout = ${Math.ceil(left)}`);
          await client.query(statement);
        } catch (error) {
          const { message, code } = error as Error & { code?: string };
          return failed(message, STOPPED.has(code ?? ""));
        }
      }
    }
    try {
      // What waits for the end of the transaction: a deferred constraint.
      await client.query("COMMIT");
    } catch (error) {
      const { message } = error as Error;
      return { path: group.at(-1)!.path, message: message.slice(0, MESSAGE), stopped: false };
    }
  }
  return undefined;
}

const byName = (a: Migration, b: Migration) => a.path.localeCompare(b.path);

/**
 * Replays what a merge leaves: first as a database of the target gets it, its migrations then the
 * new ones, which a deploy applies in one transaction; then as a new database does, all in the
 * order of their names, when that is another order. Empty tables: what a migration does to rows
 * already there is said apart (J33).
 */
export async function replayMigrations(
  backends: DevBackends,
  target: Migration[],
  merged: Migration[],
  timeoutMs = TIMEOUT_MS,
): Promise<MigrationCheck> {
  const known = new Set(target.map((migration) => migration.path));
  const applied = target.toSorted(byName);
  const added = merged.filter((migration) => !known.has(migration.path)).toSorted(byName);
  if (added.length === 0) return { state: "none" };
  const unread = [...applied, ...added].find((migration) => migration.sql === null);
  if (unread) return { state: "unknown", path: unread.path, message: "It could not be read" };

  const replay = (groups: Migration[][]) =>
    backends.scratch(timeoutMs + GRACE_MS, (client) =>
      apply(client, groups, Date.now() + timeoutMs),
    );
  const told = (failure: Failure, on: "target" | "new"): MigrationCheck =>
    failure.stopped
      ? { state: "unknown", path: failure.path, message: failure.message }
      : { state: "failed", on, path: failure.path, message: failure.message };

  // Those of the target one by one: how the deploys before grouped them is not known.
  const alone = (migrations: Migration[]) => migrations.map((migration) => [migration]);
  const upgrade = await replay([...alone(applied), added]);
  if (upgrade) {
    return known.has(upgrade.path)
      ? { state: "unknown", path: upgrade.path, message: upgrade.message }
      : told(upgrade, "target");
  }
  const all = merged.toSorted(byName);
  const order = (migrations: Migration[]) => migrations.map((one) => one.path).join("\n");
  if (order(all) !== order([...applied, ...added])) {
    const fresh = await replay(alone(all));
    if (fresh) return told(fresh, "new");
  }
  return { state: "passed" };
}
