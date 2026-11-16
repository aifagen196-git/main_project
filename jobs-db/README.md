# Jobs database (self-hosted)

The `jobs` and `collector_runs` tables move from Supabase to Postgres on our
own server. Everything else (sign-in, profiles, saved jobs, applications,
payments, files) stays on Supabase.

Three containers:

| Container | What it does |
|---|---|
| `jobs-db` | Postgres 17 with pgvector. Not reachable from the internet. |
| `jobs-rest` | PostgREST: the same REST API Supabase uses, so the collectors and the backend keep using `supabase-js`. Reached through Caddy at `https://jobsdb.aifagenlabs.com/rest/v1/`, only with the service key. |
| `jobs-db-cron` | Nightly cleanup at 03:15 UTC and a backup at 03:45 UTC. Keeps 7 days of backups in `/opt/aifagen/backups/jobs-db`, which Hostinger's weekly VPS backup also copies. |

Setting these up changes nothing on the live site. Nothing uses the new
database until the backend and collector settings are switched (a later step).

## Server setup

Run these on the server, in the project folder (the one with
`docker-compose.yml`).

### 1. DNS

In Hostinger's DNS settings for aifagenlabs.com, add an **A record**:
`jobsdb` → the server's IP (the same IP as `api`).

### 2. Secrets

Make three random values:

```bash
openssl rand -hex 24   # -> JOBS_DB_POSTGRES_PASSWORD
openssl rand -hex 24   # -> JOBS_DB_AUTHENTICATOR_PASSWORD
openssl rand -hex 32   # -> JOBS_DB_JWT_SECRET
```

Add them to the project's `.env`:

```
JOBS_DB_POSTGRES_PASSWORD=...
JOBS_DB_AUTHENTICATOR_PASSWORD=...
JOBS_DB_JWT_SECRET=...
```

Keep them out of chat, email and git.

### 3. Backup folder

```bash
sudo mkdir -p /opt/aifagen/backups/jobs-db
```

### 4. docker-compose.yml

Add these three services under `services:`:

```yaml
  jobs-db:
    image: pgvector/pgvector:0.8.0-pg17
    container_name: aifagen-jobs-db
    restart: unless-stopped
    environment:
      POSTGRES_DB: jobs
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: ${JOBS_DB_POSTGRES_PASSWORD}
      AUTHENTICATOR_PASSWORD: ${JOBS_DB_AUTHENTICATOR_PASSWORD}
    command: >
      postgres
      -c shared_buffers=256MB
      -c effective_cache_size=768MB
      -c maintenance_work_mem=128MB
      -c work_mem=8MB
      -c max_connections=50
    volumes:
      - jobs-db-data:/var/lib/postgresql/data
      - ./jobs-db/init:/docker-entrypoint-initdb.d:ro
    networks:
      - aifagen-network
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d jobs"]
      interval: 10s
      timeout: 5s
      retries: 5

  jobs-rest:
    image: postgrest/postgrest:v12.2.3
    container_name: aifagen-jobs-rest
    restart: unless-stopped
    environment:
      PGRST_DB_URI: postgres://authenticator:${JOBS_DB_AUTHENTICATOR_PASSWORD}@jobs-db:5432/jobs
      PGRST_DB_SCHEMAS: public
      PGRST_JWT_SECRET: ${JOBS_DB_JWT_SECRET}
      PGRST_DB_MAX_ROWS: "1000"
    expose:
      - "3000"
    networks:
      - aifagen-network
    depends_on:
      jobs-db:
        condition: service_healthy

  jobs-db-cron:
    image: postgres:17-alpine
    container_name: aifagen-jobs-db-cron
    restart: unless-stopped
    entrypoint: ["/bin/sh", "/jobs-db/cron/start.sh"]
    environment:
      POSTGRES_PASSWORD: ${JOBS_DB_POSTGRES_PASSWORD}
    volumes:
      - ./jobs-db:/jobs-db:ro
      - /opt/aifagen/backups/jobs-db:/backups
    networks:
      - aifagen-network
    depends_on:
      jobs-db:
        condition: service_healthy
```

And add `jobs-db-data:` under the `volumes:` section at the bottom:

```yaml
volumes:
  backend-logs:
  caddy-data:
  caddy-config:
  jobs-db-data:
```

### 5. Caddyfile

Add this block at the end:

```
# Jobs database REST API (PostgREST). Only requests with the service key work.
jobsdb.aifagenlabs.com {
    encode gzip

    handle_path /rest/v1/* {
        reverse_proxy jobs-rest:3000
    }

    handle {
        respond 404
    }

    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains; preload"
        X-Content-Type-Options "nosniff"
        -Server
    }

    log {
        output file /var/log/caddy/jobsdb-access.log
        format json
    }
}
```

### 6. Start

```bash
docker compose up -d jobs-db jobs-rest jobs-db-cron
docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile
```

The `init/` scripts run only the first time, when the `jobs-db-data` volume
is empty. To start over: `docker compose rm -sf jobs-db && docker volume rm <project>_jobs-db-data`.

### 7. Make the service key

```bash
docker run --rm --env-file .env -v "$PWD/jobs-db:/w:ro" node:22-alpine node /w/make-key.mjs
```

Add the printed key to `.env` as `JOBS_DB_SERVICE_KEY=...`. The same key goes
into GitHub (collectors repo secrets) at the switch-over step. It gives full
access to the jobs tables, so treat it like a password.

### 8. Check

```bash
# With the key: should print []
curl -s "https://jobsdb.aifagenlabs.com/rest/v1/jobs?select=id&limit=1" \
  -H "Authorization: Bearer $(grep '^JOBS_DB_SERVICE_KEY=' .env | cut -d= -f2-)"

# Without the key: should be refused (401)
curl -s -o /dev/null -w '%{http_code}\n' "https://jobsdb.aifagenlabs.com/rest/v1/jobs?select=id&limit=1"

# All three containers up, cron schedule printed
docker compose ps jobs-db jobs-rest jobs-db-cron
docker logs aifagen-jobs-db-cron
```

Send back the output of these checks (not the key).

## Switching over

Do these in order. Until step 5 the site keeps reading jobs from Supabase.

1. **Supabase migration 0033** (done 2026-11-16): each saved job has its own
   copy of the job details.
2. **Deploy the backend** (commit 2b6f9b9 or later) with `JOBS_DB_URL` and
   `JOBS_DB_SERVICE_KEY` still empty. Nothing visible changes; check that the
   Saved Jobs page still loads. Then run migration **0034** in Supabase, which
   removes the two links to the jobs table (only after this deploy: the old
   backend needs them).
3. **Pause the collectors:** collectors repo on GitHub → Actions →
   "job-engine collectors" → ⋯ → Disable workflow. Wait for a running one to
   finish.
4. **Copy the data:**
   ```bash
   docker run --rm --env-file .env -v "$PWD/jobs-db:/w:ro" node:22-alpine node /w/copy-from-supabase.mjs
   ```
   It takes a few minutes and ends with row counts for both databases; they
   must match. It can be run again safely.
5. **Point the backend at the new database.** In `.env`:
   ```
   JOBS_DB_URL=https://jobsdb.aifagenlabs.com
   JOBS_DB_SERVICE_KEY=<the key from step 7 above>
   ```
   then `docker compose up -d backend` (this recreates it with the new
   settings).
6. **Point the collectors at it.** Collectors repo → Settings → Secrets and
   variables → Actions: set `SUPABASE_URL` to `https://jobsdb.aifagenlabs.com`
   and `SUPABASE_SERVICE_ROLE_KEY` to the same service key. Enable the
   workflow again and start one run by hand (Run workflow).
7. **Check:** job matches, job search, saving a job, the Saved Jobs page,
   the tracker, and the admin Collectors and Jobs tabs. After the collector
   run, the admin Collectors tab should show the new run.

**Going back:** empty `JOBS_DB_URL` and `JOBS_DB_SERVICE_KEY`, run
`docker compose up -d backend`, and put the Supabase values back in the
collectors' GitHub secrets. The site reads Supabase again; its jobs are just
older until the collectors' next run.

**After a week without problems**, the jobs tables can be removed from
Supabase to free its space (separate SQL, given at that point).

## Day to day

- **Backup by hand:** `docker exec aifagen-jobs-db-cron sh /jobs-db/cron/nightly.sh backup`
- **Restore a backup** into an empty database:
  `docker exec -i aifagen-jobs-db pg_restore -U postgres -d jobs --clean --if-exists < /opt/aifagen/backups/jobs-db/jobs-YYYYMMDD.dump`
- **Size:** `docker exec aifagen-jobs-db psql -U postgres -d jobs -c "select pg_size_pretty(pg_database_size('jobs'))"`
