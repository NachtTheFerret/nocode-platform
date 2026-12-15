# @repo/db

Drizzle 1.0 RC (`rc` channel, exact version) on node-postgres: schema, relations, client
(`createDb`), `dbEnv()` block and migrations.

- One table per file in `src/tables/`, exported again by `src/schema.ts`. After a change,
  `pnpm --filter @repo/db db:generate` writes the migration in `migrations/`.
- `db:migrate` applies the migrations to the dev database. Each app also applies them as it starts,
  with `migrateExclusively`: an advisory lock of Postgres lets the apps through one at a time, and
  the later ones find nothing left to do. `db:migrate:test` applies them to the test database,
  `app_test` (a turbo task that the tests using the database depend on).
- Two roles: `app_rw` (the apps, the migrations) and `app_ro` (read only), created by the Postgres
  image of `docker/`.
  The tests check their rights. `app_ro` reads future tables of the `public` schema only: another
  schema it must read needs a migration written by hand (`db:generate --custom`) with
  `GRANT USAGE ON SCHEMA x TO app_ro` and
  `ALTER DEFAULT PRIVILEGES FOR ROLE app_rw IN SCHEMA x GRANT SELECT ON TABLES TO app_ro`.
