#!/bin/sh
# Entry point of the jobs-db-cron container (postgres:17-alpine).
# Schedules the nightly cleanup and backup (times are UTC) and keeps crond in
# the foreground so `docker logs aifagen-jobs-db-cron` shows each run.
set -e

# Cron jobs do not inherit the container's environment, so the password goes
# into ~/.pgpass, which psql and pg_dump read on their own.
printf 'jobs-db:5432:jobs:postgres:%s\n' "$POSTGRES_PASSWORD" > /root/.pgpass
chmod 600 /root/.pgpass

cat > /etc/crontabs/root <<'CRON'
15 3 * * * /bin/sh /jobs-db/cron/nightly.sh cleanup >> /proc/1/fd/1 2>&1
45 3 * * * /bin/sh /jobs-db/cron/nightly.sh backup >> /proc/1/fd/1 2>&1
CRON

echo "jobs-db-cron: cleanup 03:15 UTC, backup 03:45 UTC"
exec crond -f -l 8
