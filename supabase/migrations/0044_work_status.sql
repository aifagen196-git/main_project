-- Work authorization, set by the customer in Settings.
--
-- Job matching normally reads this from the resume, but most resumes don't
-- say. When set, it replaces the resume's guess:
--   citizen      US citizen (can hold a security clearance)
--   permanent    green card / permanent resident
--   authorized   allowed to work in the US, no sponsorship needed
--   sponsorship  needs an employer to sponsor a visa (H-1B, OPT, ...)
-- NULL means "not set": matching uses the resume, as before.
-- Written only by the API (profile.routes.js) with the service role.

alter table public.profiles
  add column if not exists work_status text;

alter table public.profiles
  drop constraint if exists profiles_work_status_check;
alter table public.profiles
  add constraint profiles_work_status_check
  check (work_status is null or work_status in ('citizen', 'permanent', 'authorized', 'sponsorship'));
