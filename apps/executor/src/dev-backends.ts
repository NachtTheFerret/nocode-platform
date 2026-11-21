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
      connectionString: this.urls().database.toString(),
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

  /**
   * Makes the role, the database and the Valkey user of a project, or sets their passwords
   * again: each deploy and each start of the executor runs it.
   */
  async ensure(name: string, passwords: { database: string; valkey: string }) {
    checked(name);
    await this.sql(async (client) => {
      const role = client.escapeIdentifier(name);
      const password = client.escapeLiteral(passwords.database);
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
    });
    await this.redis(async (client) => {
      await client.call("ACL", "SETUSER", name, ...valkeyRules(name, passwords.valkey));
      await this.saveUsers(client);
    });
  }

  /** Removes the database, the role, the Valkey user and the keys of a project's Dev. */
  async drop(name: string) {
    checked(name);
    await this.sql(async (client) => {
      const role = client.escapeIdentifier(name);
      await client.query(`DROP DATABASE IF EXISTS ${role} WITH (FORCE)`);
      await client.query(`DROP ROLE IF EXISTS ${role}`);
    });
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
