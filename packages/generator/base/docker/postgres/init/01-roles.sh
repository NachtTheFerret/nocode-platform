#!/bin/sh
# Runs once, when the data volume is empty. app_rw owns the database and runs
# the migrations; app_ro can only read what app_rw creates.
set -eu

psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres \
  -v rw_password="$APP_RW_PASSWORD" -v ro_password="$APP_RO_PASSWORD" -v db="$APP_DB" <<'SQL'
CREATE ROLE app_rw LOGIN PASSWORD :'rw_password';
CREATE ROLE app_ro LOGIN PASSWORD :'ro_password';
ALTER ROLE app_ro SET default_transaction_read_only = on;
CREATE DATABASE :"db" OWNER app_rw;
SQL

psql -v ON_ERROR_STOP=1 --username postgres --dbname "$APP_DB" <<'SQL'
GRANT USAGE ON SCHEMA public TO app_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE app_rw IN SCHEMA public GRANT SELECT ON TABLES TO app_ro;
SQL
