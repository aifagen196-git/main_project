-- Job boards (Greenhouse, Ashby, Lever) whose fetch keeps failing.
--
-- When a board fails, the collector leaves that company's jobs alone for the
-- run, so a temporary error never hides open jobs. But a board that is gone
-- for good (the company moved to another ATS) then keeps its jobs visible
-- forever: Cribl's 24 Greenhouse jobs stayed live for over a week.
--
-- job-engine's processors/saveJobs.js deactivateMissing() records each failed
-- board here and deletes the row when the board answers again. A board that
-- has failed in at least 3 runs over at least 7 days is treated as gone and
-- its jobs are hidden like any other job no longer listed.
-- Written only by job-engine with the service-role key.

create table if not exists public.collector_board_failures (
  source          text not null,
  company         text not null,
  first_failed_at timestamptz not null default now(),
  last_failed_at  timestamptz not null default now(),
  fails           integer not null default 1,
  primary key (source, company)
);

alter table public.collector_board_failures enable row level security;
-- No policies: only the service role (which bypasses RLS) reads or writes it.
