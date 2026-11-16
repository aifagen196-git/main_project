-- Saved jobs and applications stop depending on the jobs table, which moves
-- to its own database (jobs-db/).
--
-- * saved_jobs gets job_snapshot: a copy of the job's details, so a saved job
--   still shows after the job itself is deleted. Existing rows are filled in
--   from the jobs table here; the backend fills it on every new save.
--   The column list matches backend/src/services/jobs/jobSnapshot.js.
-- * Both foreign keys to jobs are dropped: a foreign key cannot point to
--   another database. applications already store company, role and apply
--   link on their own row.
--
-- Run this BEFORE deploying the backend that reads job_snapshot.

alter table public.saved_jobs
  add column if not exists job_snapshot jsonb;

update public.saved_jobs s
set job_snapshot = jsonb_build_object(
  'id',                 j.id,
  'title',              j.title,
  'company',            j.company,
  'location',           j.location,
  'remote',             j.remote,
  'employment_type',    j.employment_type,
  'salary',             j.salary,
  'source',             j.source,
  'source_publisher',   j.source_publisher,
  'apply_url',          j.apply_url,
  'skills',             j.skills,
  'skills_required',    j.skills_required,
  'skills_preferred',   j.skills_preferred,
  'role_family',        j.role_family,
  'min_years',          j.min_years,
  'is_remote_us',       j.is_remote_us,
  'country',            j.country,
  'state',              j.state,
  'posted_date',        j.posted_date,
  'work_auth_required', j.work_auth_required,
  'description',        left(j.description, 2000)
)
from public.jobs j
where j.id = s.job_id
  and s.job_snapshot is null;

alter table public.saved_jobs   drop constraint if exists saved_jobs_job_id_fkey;
alter table public.applications drop constraint if exists applications_job_id_fkey;
