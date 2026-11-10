#!/bin/sh
# The database of the tests, next to that of the app, when APP_TEST_DB names it: in dev only,
# where docker/compose.yaml sets it. Runs once on an empty volume, and again from
# `pnpm bootstrap`, which brings it back if it was dropped: each step leaves what exists.
set -eu

if [ -z "${APP_TEST_DB:-}" ]; then
  exit 0
fi

psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres -v db="$APP_TEST_DB" <<'SQL'
SELECT format('CREATE DATABASE %I OWNER app_rw', :'db')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'db')\gexec
SQL

# As 01-roles.sh does for the database of the app.
psql -v ON_ERROR_STOP=1 --username postgres --dbname "$APP_TEST_DB" <<'SQL'
GRANT USAGE ON SCHEMA public TO app_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE app_rw IN SCHEMA public GRANT SELECT ON TABLES TO app_ro;
SQL
