-- Jobs database: the `jobs` and `collector_runs` tables moved off Supabase.
-- Runs once, after 00_roles.sh, when the jobs-db volume is first created.
--
-- Matches the Supabase tables as of migration 0032 (columns, defaults,
-- indexes, triggers), so the collectors and the backend work unchanged
-- through PostgREST.
--
-- Not carried over:
--   * Foreign keys from saved_jobs / applications. Those tables stay on
--     Supabase and keep their own copy of the job details, so a job can be
--     deleted here without breaking them.
--   * Row-level security. Only PostgREST (service_role key) and the nightly
--     cron container can reach this database.
--   * pg_cron. The jobs-db-cron container runs the nightly cleanup instead.

create extension if not exists pg_trgm;
create extension if not exists vector;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.jobs (
  id                 uuid primary key default gen_random_uuid(),
  title              text not null,
  company            text not null,
  location           text,
  remote             boolean default false,
  employment_type    text,
  salary             text,
  description        text,
  source             text not null,
  source_job_id      text,
  apply_url          text not null,
  skills             text[],
  match_score        integer default 0,
  created_at         timestamptz default now(),
  is_active          boolean default true,
  expires_at         timestamptz,
  last_seen          timestamptz default now(),
  posted_date        timestamptz,
  country            text,
  state              text,
  profile            jsonb,
  role_family        text,
  min_years          integer default 0,
  is_remote_us       boolean default false,
  skills_required    text[] default '{}'::text[],
  skills_preferred   text[] default '{}'::text[],
  fetched_at         timestamptz default now(),
  embedding          vector(1536),
  source_publisher   text,
  work_auth_required text,
  constraint jobs_source_job_unique unique (source, source_job_id)
);

create table public.collector_runs (
  id          uuid primary key default gen_random_uuid(),
  source      text not null,
  started_at  timestamptz not null,
  finished_at timestamptz,
  success     boolean,
  saved       integer,
  failed      integer,
  error       text,
  created_at  timestamptz not null default now(),
  new_jobs    integer
);

-- Same as Supabase migration 0045: boards whose fetch keeps failing.
create table public.collector_board_failures (
  source          text not null,
  company         text not null,
  first_failed_at timestamptz not null default now(),
  last_failed_at  timestamptz not null default now(),
  fails           integer not null default 1,
  primary key (source, company)
);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------

create index jobs_title_trgm_idx             on public.jobs using gin (title gin_trgm_ops);
create index jobs_company_trgm_idx           on public.jobs using gin (company gin_trgm_ops);
-- Must match PostgREST's `description.wfts(english)` filter to be used.
create index jobs_description_fts_idx        on public.jobs using gin (to_tsvector('english'::regconfig, description));
create index jobs_work_auth_required_idx     on public.jobs (work_auth_required);
create index jobs_embedding_idx              on public.jobs using ivfflat (embedding vector_cosine_ops) with (lists = 100);
create index jobs_active_expires_idx         on public.jobs (is_active, expires_at);
create index jobs_is_active_search_idx       on public.jobs (is_active);
create index jobs_country_idx                on public.jobs (country);
create index jobs_role_family_idx            on public.jobs (role_family);
create index jobs_inactive_last_seen_idx     on public.jobs (last_seen) where is_active = false;
create index jobs_source_active_lastseen_idx on public.jobs (source, is_active, last_seen);
create index jobs_last_seen_idx              on public.jobs (last_seen);

create index collector_runs_source_started_idx on public.collector_runs (source, started_at desc);

-- ---------------------------------------------------------------------------
-- Triggers (same as Supabase migrations 0031 and 0032)
-- ---------------------------------------------------------------------------

-- Descriptions are capped at 8,000 characters.
create function public.jobs_cap_description()
returns trigger
language plpgsql
as $$
begin
  if new.description is not null and length(new.description) > 8000 then
    new.description := left(new.description, 8000);
  end if;
  return new;
end;
$$;

create trigger jobs_cap_description
  before insert or update of description on public.jobs
  for each row execute function public.jobs_cap_description();

-- Collectors re-save every job on each run. When a long value is unchanged,
-- keep the stored copy so Postgres does not write a new one (and leave the
-- old one behind as dead space). Runs after jobs_cap_description (triggers
-- fire in name order).
create function public.jobs_keep_unchanged_values()
returns trigger
language plpgsql
as $$
begin
  if new.description is not distinct from old.description then
    new.description := old.description;
  end if;
  if new.profile is not distinct from old.profile then
    new.profile := old.profile;
  end if;
  if new.skills is not distinct from old.skills then
    new.skills := old.skills;
  end if;
  if new.skills_required is not distinct from old.skills_required then
    new.skills_required := old.skills_required;
  end if;
  if new.skills_preferred is not distinct from old.skills_preferred then
    new.skills_preferred := old.skills_preferred;
  end if;
  return new;
end;
$$;

create trigger jobs_keep_unchanged_values
  before update on public.jobs
  for each row execute function public.jobs_keep_unchanged_values();

-- ---------------------------------------------------------------------------
-- Nightly cleanup (called by the jobs-db-cron container)
-- ---------------------------------------------------------------------------
-- Unlike the Supabase versions, these do not check saved_jobs/applications:
-- those live in the other database and keep their own copy of the job.

-- Deletes jobs that expired, or that no collector has seen for
-- p_max_age_days, counted from the last successful collector run (so a
-- collector outage does not empty the table).
create function public.cleanup_old_jobs(
  p_max_age_days integer default 14,
  p_batch_size   integer default 1000,
  p_max_batches  integer default 200
)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_ref     timestamptz := least(
    now(),
    coalesce((select max(started_at) from public.collector_runs where success), now())
  );
  v_cutoff  timestamptz := v_ref - make_interval(days => p_max_age_days);
  v_deleted integer := 0;
  v_batch   integer;
  v_i       integer := 0;
begin
  loop
    v_i := v_i + 1;
    exit when v_i > p_max_batches;

    with doomed as (
      select j.id
      from public.jobs j
      where j.expires_at < v_ref or j.last_seen < v_cutoff
      limit p_batch_size
      for update skip locked
    )
    delete from public.jobs j
    using doomed d
    where j.id = d.id;

    get diagnostics v_batch = row_count;
    v_deleted := v_deleted + v_batch;
    exit when v_batch = 0;
  end loop;

  return v_deleted;
end;
$$;

-- Deletes jobs the collectors hid more than p_inactive_days ago.
create function public.cleanup_inactive_jobs(
  p_inactive_days integer default 3,
  p_batch_size    integer default 1000,
  p_max_batches   integer default 200
)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_cutoff  timestamptz := now() - make_interval(days => p_inactive_days);
  v_deleted integer := 0;
  v_batch   integer;
  v_i       integer := 0;
begin
  loop
    v_i := v_i + 1;
    exit when v_i > p_max_batches;

    with doomed as (
      select j.id
      from public.jobs j
      where j.is_active = false
        and j.last_seen < v_cutoff
      limit p_batch_size
      for update skip locked
    )
    delete from public.jobs j
    using doomed d
    where j.id = d.id;

    get diagnostics v_batch = row_count;
    v_deleted := v_deleted + v_batch;
    exit when v_batch = 0;
  end loop;

  return v_deleted;
end;
$$;

-- Collector runs older than 60 days are only noise in the admin panel.
create function public.cleanup_old_collector_runs(p_keep_days integer default 60)
returns integer
language sql
set search_path = public
as $$
  with gone as (
    delete from public.collector_runs
    where started_at < now() - make_interval(days => p_keep_days)
    returning 1
  )
  select count(*)::integer from gone;
$$;

-- Per-source counts for the admin console (same as supabase migration 0042).
create or replace function public.admin_job_source_stats(p_since timestamptz default now() - interval '1 day')
returns table (source text, total bigint, active bigint, seen_since bigint)
language sql
stable
set statement_timeout = '30s'
as $$
  select j.source,
         count(*),
         count(*) filter (where j.is_active),
         count(*) filter (where j.last_seen >= p_since)
  from public.jobs j
  group by j.source;
$$;

-- ---------------------------------------------------------------------------
-- Access: only service_role (PostgREST with the service key)
-- ---------------------------------------------------------------------------

grant usage on schema public to service_role;

grant select, insert, update, delete on all tables in schema public to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;

revoke execute on all functions in schema public from public;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public revoke execute on functions from public;
alter default privileges in schema public grant execute on functions to service_role;
