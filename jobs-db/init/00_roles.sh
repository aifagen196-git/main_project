#!/bin/sh
# Runs once, when the jobs-db volume is first created (docker-entrypoint-initdb.d).
#
# PostgREST connects as `authenticator` and switches to `service_role` for
# requests that carry a key signed with JOBS_DB_JWT_SECRET. There is no
# anonymous role: a request without a valid key is refused.
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v pw="$AUTHENTICATOR_PASSWORD" <<'SQL'
create role service_role nologin bypassrls;
create role authenticator noinherit login password :'pw';
grant service_role to authenticator;
SQL
