import { randomBytes } from "node:crypto";

import { Redis } from "ioredis";
import pg from "pg";

/** Dev cannot run: the executor was given no Postgres or no Valkey to make its bases in. */
export class DevUnavailable extends Error {}

/** The name of a project's role, database and Valkey user: that of its system user. */
const NAME = /^p_[0-9a-f]{24}$/;

function checked(name: string) {
  if (!NAME.test(name)) throw new Error(`Not the name of a project: ${name}`);
  return name;
}

/**
 * The name of a temporary database and of its role: the time it was made, then chance. The time
 * tells those an executor left as it stopped from those another one uses now.
 */
const SCRATCH = /^m_([0-9a-f]{12})[0-9a-f]{12}$/;

function scratchName() {
  return `m_${Date.now().toString(16).padStart(12, "0")}${randomBytes(6).toString("hex")}`;
}

/** How long a temporary database may be there, in milliseconds: no work on one lasts as much. */
const SCRATCH_AGE_MS = 3_600_000;

/**
 * What a project's Dev may do in Valkey: everything on the keys and channels of its prefix, and
 * nothing that reaches past them (KEYS, FLUSHALL, CONFIG…, the `dangerous` commands), but for
 * what its queues ask when they connect.
 */
export function valkeyRules(name: string, password: string) {
  return [
    "reset",
    "on",
    `>${password}`,
    `~${name}:*`,
    `&${name}:*`,
    "+@all",
    "-@dangerous",
    "+info",
    "+client|setname",
    "+client|getname",
    "+client|id",
  ];
}

/**
 * The bases of Dev: a role and a database per project in a Postgres, a user per project in a
 * Valkey, made through connections that may create them (DEV_DATABASE_URL, DEV_VALKEY_URL).
 * The role of a project reaches its own database only, and makes no role nor database.
 */
export class DevBackends {
  private readonly database: URL | undefined;
  private readonly valkey: URL | undefined;

  constructor(databaseUrl: string | undefined, valkeyUrl: string | undefined) {
    this.database = databaseUrl ? new URL(databaseUrl) : undefined;
    this.valkey = valkeyUrl ? new URL(valkeyUrl) : undefined;
  }

  get available() {
    return this.database !== undefined && this.valkey !== undefined;
  }

  private urls() {
    if (!this.database || !this.valkey) {
      throw new DevUnavailable("Dev needs DEV_DATABASE_URL and DEV_VALKEY_URL");
    }
    return { database: this.database, valkey: this.valkey };
  }

  private databaseUrl() {
    if (!this.database) throw new DevUnavailable("This needs DEV_DATABASE_URL");
    return this.database;
  }

  /** Where the Dev of a project finds its database, as its own role. */
  databaseUrlFor(name: string, password: string) {
    const { database } = this.urls();
    return `postgres://${checked(name)}:${password}@${database.host}/${name}`;
  }

  /** Where the Dev of a project finds Valkey, as its own user; its keys start with its name. */
  valkeyUrlFor(name: string, password: string) {
    const { valkey } = this.urls();
    return `redis://${checked(name)}:${password}@${valkey.host}`;
  }

  private async sql<T>(work: (client: pg.Client) => Promise<T>) {
    const client = new pg.Client({
      connectionString: this.databaseUrl().toString(),
      connectionTimeoutMillis: 10_000,
    });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  }

  private async redis<T>(work: (client: Redis) => Promise<T>) {
    const client = new Redis(this.urls().valkey.toString(), {
      // Its user may not read INFO, which the ready check sends; and nothing waits forever.
      enableReadyCheck: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 10_000,
      lazyConnect: true,
      // One attempt: a Valkey that is down fails the step, it is not tried again behind it.
      retryStrategy: () => null,
    });
    client.on("error", () => {});
    try {
      await client.connect();
      return await work(client);
    } finally {
      client.disconnect();
    }
  }

  /** Writes the users of Valkey to its ACL file, when it has one: they outlive its restart. */
  private async saveUsers(client: Redis) {
    try {
      await client.call("ACL", "SAVE");
    } catch (error) {
      // A Valkey without an ACL file, as in development, keeps them until it stops.
      if (!/ACL file/i.test((error as Error).message)) throw error;
    }
  }

  /** Makes a role and a database it owns, both of one name, or sets its password again. */
  private async makeDatabase(client: pg.Client, name: string, secret: string) {
    const role = client.escapeIdentifier(name);
    const password = client.escapeLiteral(secret);
    const roles = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name]);
    // Made without any right: an ALTER that named SUPERUSER, even to refuse it, would need a
    // superuser, which the executor's role is not.
    await client.query(
      roles.rowCount === 0
        ? `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${password}`
        : `ALTER ROLE ${role} WITH LOGIN PASSWORD ${password}`,
    );
    // The executor's own role makes the database its owner, and drops it later: both need it
    // to be a member of the project's role, which it made.
    await client.query(`GRANT ${role} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`);
    const databases = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (databases.rowCount === 0) {
      await client.query(`CREATE DATABASE ${role} OWNER ${role}`);
    }
    // Its owner alone connects: never the role of another project.
    await client.query(`REVOKE ALL ON DATABASE ${role} FROM PUBLIC`);
  }

  private async dropDatabase(client: pg.Client, name: string) {
    const role = client.escapeIdentifier(name);
    await client.query(`DROP DATABASE IF EXISTS ${role} WITH (FORCE)`);
    await client.query(`DROP ROLE IF EXISTS ${role}`);
  }

  /**
   * Removes the temporary databases and roles an executor left as it stopped. One that does not go
   * stays for the next time, and never fails the work that comes after: two at once remove the same
   * ones, and Postgres refuses the second.
   */
  private async dropOldScratches(client: pg.Client) {
    const { rows } = await client.query<{ name: string }>(
      "SELECT datname AS name FROM pg_database UNION SELECT rolname FROM pg_roles",
    );
    for (const { name } of rows) {
      const made = SCRATCH.exec(name)?.[1];
      if (made !== undefined && Number.parseInt(made, 16) < Date.now() - SCRATCH_AGE_MS) {
        await this.dropDatabase(client, name).catch(() => {});
      }
    }
  }

  /**
   * Runs work on an empty database made for it, as a role made for it, which reaches no other
   * database: what the work runs is the code of a project. Both go once it ends, whatever it did,
   * or once `limitMs` is over, which ends what it runs there.
   */
  async scratch<T>(limitMs: number, work: (client: pg.Client) => Promise<T>): Promise<T> {
    const { host } = this.databaseUrl();
    const name = scratchName();
    const password = randomBytes(24).toString("hex");
    try {
      await this.sql(async (client) => {
        await this.dropOldScratches(client);
        await this.makeDatabase(client, name, password);
      });
    } catch (error) {
      throw new DevUnavailable("The Postgres of Dev made no temporary database", { cause: error });
    }
    const drop = () =>
      this.sql((client) => this.dropDatabase(client, name)).catch(() => {
        // Left there: the next work removes it once it is old.
      });
    const limit = setTimeout(() => void drop(), limitMs);
    try {
      const client = new pg.Client({
        connectionString: `postgres://${name}:${password}@${host}/${name}`,
        connectionTimeoutMillis: 10_000,
      });
      // Ended by Postgres, or the network: the query that runs says it.
      client.on("error", () => {});
      await client.connect();
      try {
        return await work(client);
      } finally {
        await client.end();
      }
    } finally {
      clearTimeout(limit);
      await drop();
    }
  }

  /**
   * Makes the role, the database and the Valkey user of a project, or sets their passwords
   * again: each deploy and each start of the executor runs it.
   */
  async ensure(name: string, passwords: { database: string; valkey: string }) {
    checked(name);
    await this.sql((client) => this.makeDatabase(client, name, passwords.database));
    await this.redis(async (client) => {
      await client.call("ACL", "SETUSER", name, ...valkeyRules(name, passwords.valkey));
      await this.saveUsers(client);
    });
  }

  /**
   * The names of the migrations the database of a project's Dev has applied, as drizzle keeps them
   * there. Read as the project's own role, in the time of a page; none before the first.
   */
  async appliedMigrations(name: string, password: string): Promise<string[]> {
    const client = new pg.Client({
      connectionString: this.databaseUrlFor(name, password),
      connectionTimeoutMillis: 10_000,
      statement_timeout: 10_000,
    });
    // Ended by Postgres, or the network: the query that runs says it.
    client.on("error", () => {});
    try {
      await client.connect();
      const { rows: tables } = await client.query<{ found: string | null }>(
        "SELECT to_regclass('drizzle.__drizzle_migrations')::text AS found",
      );
      if (!tables[0]?.found) return [];
      const { rows } = await client.query<{ name: string }>(
        "SELECT name FROM drizzle.__drizzle_migrations WHERE name IS NOT NULL",
      );
      return rows.map((row) => row.name);
    } catch (error) {
      throw new DevUnavailable("The database of this Dev does not say what it applied", {
        cause: error,
      });
    } finally {
      await client.end().catch(() => {});
    }
  }

  /** Removes the database, the role, the Valkey user and the keys of a project's Dev. */
  async drop(name: string) {
    checked(name);
    await this.sql((client) => this.dropDatabase(client, name));
    await this.redis(async (client) => {
      await client.call("ACL", "DELUSER", name);
      await this.saveUsers(client);
      let cursor = "0";
      do {
        const [next, keys] = await client.scan(cursor, "MATCH", `${name}:*`, "COUNT", 1000);
        if (keys.length > 0) await client.unlink(...keys);
        cursor = next;
      } while (cursor !== "0");
    });
  }
}
