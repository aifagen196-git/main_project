-- Keep the database under the Supabase free plan's 500 MB while the job pool
-- grows (49,759 live jobs on 2026-11-19, database at 375 MB).
--
-- 1. Descriptions are capped at 5,000 characters (was 8,000, migration 0031).
--    Matching reads skills and requirements, which postings state in the
--    first part; the collectors put requirement lists right after the intro
--    (Lever) for the same reason. Existing longer descriptions were trimmed
--    in batches after this ran, then the table was rebuilt.
-- 2. Hidden jobs are deleted after 1 day instead of 3 (nightly cron).

create or replace function public.jobs_cap_description()
returns trigger
language plpgsql
as $$
begin
  if new.description is not null and length(new.description) > 5000 then
    new.description := left(new.description, 5000);
  end if;
  return new;
end;
$$;

select cron.alter_job(
  (select jobid from cron.job where jobname = 'cleanup-inactive-jobs'),
  command := 'select public.cleanup_inactive_jobs(1);'
);
