#!/bin/sh
# Nightly jobs for the jobs database. Usage: nightly.sh cleanup | backup
# Can also be run by hand:
#   docker exec aifagen-jobs-db-cron sh /jobs-db/cron/nightly.sh backup
set -e

PSQL="psql -h jobs-db -U postgres -d jobs -v ON_ERROR_STOP=1 -qtA"
KEEP_BACKUPS_DAYS=7

stamp() { date -u '+%Y-%m-%d %H:%M:%S UTC'; }

case "$1" in
  cleanup)
    echo "$(stamp) cleanup_old_jobs(10):       $($PSQL -c 'select public.cleanup_old_jobs(10)') deleted"
    echo "$(stamp) cleanup_inactive_jobs(3):   $($PSQL -c 'select public.cleanup_inactive_jobs(3)') deleted"
    echo "$(stamp) cleanup_old_collector_runs: $($PSQL -c 'select public.cleanup_old_collector_runs(60)') deleted"
    ;;
  backup)
    file="/backups/jobs-$(date -u +%Y%m%d).dump"
    pg_dump -h jobs-db -U postgres -d jobs -Fc -f "$file.tmp"
    mv "$file.tmp" "$file"
    find /backups -name 'jobs-*.dump' -mtime +"$KEEP_BACKUPS_DAYS" -delete
    echo "$(stamp) backup written: $file ($(du -h "$file" | cut -f1))"
    ;;
  *)
    echo "usage: nightly.sh cleanup | backup" >&2
    exit 1
    ;;
esac
