-- Per-source job counts for the admin console (Collectors and Job Sources
-- pages) in one grouped query, instead of two or three separate COUNTs per
-- source (100+ requests, 5-28 s, some hitting the statement timeout).
-- Uses jobs_source_active_lastseen_idx (index-only scan). API only.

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

revoke all on function public.admin_job_source_stats(timestamptz) from public, anon, authenticated;
grant execute on function public.admin_job_source_stats(timestamptz) to service_role;
