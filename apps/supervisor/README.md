# @repo/supervisor

The process of the image of the tool (ADR 0021), under `tini`. Node runs it as is
(`node src/main.ts`): it has no dependency.

## What it does

1. **The volume**: the folders of `/data`, each with its owner (`postgres`, `valkey`, `caddy`), and
   `/data/secrets.json`, which only root can read, made at the first start.
2. **Postgres**: `initdb` the first time, its access rules (the superuser by its system user only,
   the other roles with a password, on `127.0.0.1`), then the role `app_rw` and the database
   `nocode`, made or updated at each start.
3. **Valkey**: its configuration and its users (no default user; the one of the API, `nocode`, by the
   hash of its password), then it waits for Valkey to listen.
4. **The executor, the API and Caddy**, each with only the environment it needs: Caddy and the
   executor see no password of the tool's database.

A service that stops starts again after 1 s, then after a wait that doubles at each stop in a row, up
to 30 s; one minute of running puts it back to 1 s. When the container stops, it stops Caddy, the API
and the executor, then Valkey and Postgres, each in 8 s at most.

## The secrets

`/data/secrets.json` keeps the passwords of the API and the executor for Postgres and Valkey, which
each start sets again, and the two secrets of the API (`ENVIRONMENT_KEYS_SECRET`, `EXECUTOR_SECRET`).
The role of the executor, `nocode_executor`, only creates the roles and the databases of Dev, and
reaches only the `postgres` database; its Valkey user, `executor`, only manages the users and clears
the keys of a deleted project. A missing secret (a file from an older version) is made; a damaged
value stops the start, because making a new one would lose every sealed key.

## Development

`pnpm --filter @repo/supervisor test`: the secrets, the configurations, and the restart and stop of
real Node processes. The rest is checked in the image (`docs/user/installation.md`).
