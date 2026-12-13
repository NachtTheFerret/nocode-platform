import { createHash } from "node:crypto";

import type { Secrets } from "#src/secrets";

/** A system user of the image, as `/etc/passwd` names it. */
export type Account = { uid: number; gid: number; home: string };

/** What the supervisor starts, and how it stops it. */
export type Service = {
  name: string;
  command: string;
  args: string[];
  cwd: string;
  /** All the environment it gets: nothing of the container's but what is named here. */
  env: Record<string, string>;
  /** Root when undefined. */
  user?: Account | undefined;
  stopSignal?: NodeJS.Signals;
};

/** Where everything lives: the volume, and the apps of the image. */
export const PATHS = {
  data: "/data",
  secrets: "/data/secrets.json",
  postgres: "/data/postgres",
  valkey: "/data/valkey",
  valkeyConfig: "/data/valkey/valkey.conf",
  valkeyAcl: "/data/valkey/users.acl",
  caddy: "/data/caddy",
  workspaces: "/data/workspaces",
  api: "/app/api",
  executor: "/app/executor",
  caddyfile: "/etc/caddy/Caddyfile",
  postgresSocket: "/var/run/postgresql",
};

export const PORTS = { postgres: 5432, valkey: 6379, api: 3000, executor: 3200 };

/** The database of the tool, and the role of the API, which owns it. */
export const DATABASE = { name: "nocode", role: "app_rw" };

/** The Valkey user of the API. */
export const VALKEY_USER = "nocode";

/**
 * The executor's role in Postgres and user in Valkey: they make the role, the database and the
 * Valkey user of each project's Dev (ADR 0021), and nothing else.
 */
export const EXECUTOR = { role: "nocode_executor", valkeyUser: "executor" };

/** The users of `/etc/passwd`, by name. */
export function parsePasswd(text: string) {
  const users = new Map<string, Account>();
  for (const line of text.split("\n")) {
    const [name, , uid, gid, , home] = line.split(":");
    if (!name || uid === undefined || gid === undefined) continue;
    users.set(name, { uid: Number(uid), gid: Number(gid), home: home ?? "/" });
  }
  return users;
}

/**
 * Who reaches Postgres, and how: the superuser from its own system user only (the supervisor,
 * later the executor), every role else with its password, over TCP on this machine. The code of
 * the projects runs here too, as users of their own: it has no password of the tool.
 */
export function pgHba() {
  return [
    "# Written by the supervisor at each start: an edit here is lost.",
    "local all postgres peer",
    "host all all 127.0.0.1/32 scram-sha-256",
    "",
  ].join("\n");
}

/**
 * The role and the database of the tool, made or set again at each start: a lost password comes
 * back from the secrets. Fed to psql on its standard input, so that no password is in a command
 * line, which every user of the machine reads.
 */
export function bootstrapSql(secrets: Secrets) {
  const { name, role } = DATABASE;
  const executor = EXECUTOR.role;
  return `\\set ON_ERROR_STOP on
\\set password '${secrets.appRwPassword}'
\\set executor_password '${secrets.executorDatabasePassword}'
SELECT 'CREATE ROLE ${role}' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}')\\gexec
ALTER ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'password';
SELECT 'CREATE DATABASE ${name} OWNER ${role}' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${name}')\\gexec
-- Its owner alone connects to it; nobody but the superuser to the database postgres.
REVOKE ALL ON DATABASE ${name} FROM PUBLIC;
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
-- The executor makes the roles and the databases of Dev: it can only change those it made, and
-- reaches the database postgres only, to do so.
SELECT 'CREATE ROLE ${executor}' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${executor}')\\gexec
ALTER ROLE ${executor} WITH LOGIN NOSUPERUSER CREATEDB CREATEROLE PASSWORD :'executor_password';
GRANT CONNECT ON DATABASE postgres TO ${executor};
`;
}

/** Valkey on this machine only, every write logged, its users in an ACL file. */
export function valkeyConfig() {
  return [
    "# Written by the supervisor at each start: an edit here is lost.",
    "bind 127.0.0.1",
    `port ${PORTS.valkey}`,
    "protected-mode yes",
    "daemonize no",
    `dir ${PATHS.valkey}`,
    // A restart loses no job.
    "appendonly yes",
    `aclfile ${PATHS.valkeyAcl}`,
    "",
  ].join("\n");
}

/**
 * The users of Valkey: no default user, the API's and the executor's with their passwords (as a
 * hash). The executor's may only manage users and clear the keys of a project. The other lines
 * stay, as Valkey wrote them: the users of the projects' Dev, which the executor makes.
 */
export function valkeyAcl(
  existing: string | undefined,
  passwords: { api: string; executor: string },
) {
  const ours = new Set(["default", VALKEY_USER, EXECUTOR.valkeyUser]);
  const kept = (existing ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => {
      const [keyword, name] = line.split(/\s+/);
      return keyword === "user" && name !== undefined && !ours.has(name);
    });
  const hash = (password: string) => createHash("sha256").update(password).digest("hex");
  return [
    "user default off resetpass -@all",
    `user ${VALKEY_USER} on #${hash(passwords.api)} ~* &* +@all`,
    `user ${EXECUTOR.valkeyUser} on #${hash(passwords.executor)} ~p_* resetchannels -@all ` +
      "+acl|setuser +acl|deluser +acl|save +scan +unlink +ping",
    ...kept,
    "",
  ].join("\n");
}

type Context = {
  secrets: Secrets;
  /** The environment of the container: SITE_ADDRESS and the few others it may set. */
  env: NodeJS.ProcessEnv;
  users: { postgres: Account; valkey: Account; nocode: Account; caddy: Account };
};

const DEFAULT_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** Present only when the container sets it. */
function optional(env: NodeJS.ProcessEnv, ...names: string[]) {
  return Object.fromEntries(
    names.flatMap((name) => (env[name] ? [[name, env[name]]] : [])),
  ) as Record<string, string>;
}

/** The address Caddy serves: the domain of SITE_ADDRESS, or plain http on port 80. */
export function siteAddress(env: NodeJS.ProcessEnv) {
  return env.SITE_ADDRESS?.trim() || ":80";
}

/**
 * What the image runs, in the order it starts: Postgres and Valkey, which the others wait for
 * (`main.ts`), then the executor, the API and Caddy. Each one gets what it needs and nothing
 * more: Caddy and the executor never see a password of the database.
 */
export function services({ secrets, env, users }: Context): Service[] {
  const site = siteAddress(env);
  // The image's, which names the programs of Postgres too.
  const PATH = env.PATH || DEFAULT_PATH;
  return [
    {
      name: "postgres",
      command: "postgres",
      args: [
        "-D",
        PATHS.postgres,
        "-c",
        "listen_addresses=127.0.0.1",
        "-c",
        `port=${PORTS.postgres}`,
        // The databases of the projects' Dev are here too: an error logs neither its statement
        // nor its detail (« Failing row contains (…) »), which hold the data of their users. Its
        // message stays, and the client that sent it has the rest.
        "-c",
        "log_error_verbosity=terse",
        "-c",
        "log_min_error_statement=panic",
      ],
      cwd: PATHS.postgres,
      env: { PATH, HOME: users.postgres.home, ...optional(env, "LANG", "TZ") },
      user: users.postgres,
      // Fast shutdown: the clients are stopped by then.
      stopSignal: "SIGINT",
    },
    {
      name: "valkey",
      command: "valkey-server",
      args: [PATHS.valkeyConfig],
      cwd: PATHS.valkey,
      env: { PATH, HOME: PATHS.valkey, ...optional(env, "TZ") },
      user: users.valkey,
    },
    {
      name: "executor",
      command: "node",
      args: ["dist/main.js"],
      cwd: PATHS.executor,
      // Root: it makes a system user for each project, and runs its commands as that user.
      env: {
        PATH,
        HOME: "/root",
        NODE_ENV: "production",
        HOST: "127.0.0.1",
        PORT: String(PORTS.executor),
        WORKSPACES_DIR: PATHS.workspaces,
        EXECUTOR_SECRET: secrets.executorSecret,
        // The executor's own role and user, which make those of each project's Dev.
        DEV_DATABASE_URL: `postgres://${EXECUTOR.role}:${secrets.executorDatabasePassword}@127.0.0.1:${PORTS.postgres}/postgres`,
        DEV_VALKEY_URL: `redis://${EXECUTOR.valkeyUser}:${secrets.executorValkeyPassword}@127.0.0.1:${PORTS.valkey}`,
        ...optional(env, "LOG_LEVEL", "TZ"),
      },
    },
    {
      name: "api",
      command: "node",
      args: ["dist/main.js"],
      cwd: PATHS.api,
      env: {
        PATH,
        HOME: users.nocode.home,
        NODE_ENV: "production",
        HOST: "127.0.0.1",
        PORT: String(PORTS.api),
        DATABASE_URL: `postgres://${DATABASE.role}:${secrets.appRwPassword}@127.0.0.1:${PORTS.postgres}/${DATABASE.name}`,
        VALKEY_URL: `redis://${VALKEY_USER}:${secrets.valkeyPassword}@127.0.0.1:${PORTS.valkey}/0`,
        ENVIRONMENT_KEYS_SECRET: secrets.environmentKeysSecret,
        EXECUTOR_URL: `http://127.0.0.1:${PORTS.executor}`,
        EXECUTOR_SECRET: secrets.executorSecret,
        // Caddy passes the Host of the page on: the API answers under the name of the site, and
        // under those ALLOWED_HOSTS adds (a VPN name, when the site is plain http on port 80).
        ALLOWED_HOSTS: [site, env.ALLOWED_HOSTS].filter(Boolean).join(","),
        ...optional(env, "LOG_LEVEL", "ENVIRONMENT_ADDRESSES", "TZ"),
      },
      user: users.nocode,
    },
    {
      name: "caddy",
      command: "caddy",
      args: ["run", "--config", PATHS.caddyfile, "--adapter", "caddyfile"],
      cwd: PATHS.caddy,
      env: {
        PATH,
        HOME: PATHS.caddy,
        XDG_DATA_HOME: `${PATHS.caddy}/data`,
        XDG_CONFIG_HOME: `${PATHS.caddy}/config`,
        SITE_ADDRESS: site,
        API_UPSTREAM: `127.0.0.1:${PORTS.api}`,
        // Its admin endpoint would let the code of any project change the site.
        CADDY_ADMIN: "off",
        ...optional(env, "TZ"),
      },
      user: users.caddy,
    },
  ];
}
