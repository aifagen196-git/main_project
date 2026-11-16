-- Saved jobs and applications stop linking to the jobs table, which moves to
-- its own database (jobs-db/). A foreign key cannot point to another
-- database. Saved jobs keep a copy of the job (0033); applications already
-- store company, role and apply link on their own row.
--
-- Run this only AFTER the backend from 2b6f9b9 or later is deployed: older
-- backends join saved_jobs to jobs through saved_jobs_job_id_fkey.

alter table public.saved_jobs   drop constraint if exists saved_jobs_job_id_fkey;
alter table public.applications drop constraint if exists applications_job_id_fkey;
