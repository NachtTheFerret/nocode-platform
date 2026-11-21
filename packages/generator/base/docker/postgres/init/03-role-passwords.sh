#!/bin/sh
# The roles of the app take the passwords docker/.env gives the container. Runs once on an empty
# volume, after 01-roles.sh made them, and again from `pnpm bootstrap`: a volume made with other
# passwords, before the .env files were written again, follows them. psql reads them from the
# environment (\getenv), never from its command line.
set -eu

psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres <<'SQL'
\getenv rw_password APP_RW_PASSWORD
\getenv ro_password APP_RO_PASSWORD
ALTER ROLE app_rw PASSWORD :'rw_password';
ALTER ROLE app_ro PASSWORD :'ro_password';
SQL
