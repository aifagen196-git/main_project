-- Which employee (recruiter) looks after which consultant (customer profile).
-- One recruiter per consultant; a recruiter can have many. Managed in the
-- admin console under Team > Recruiter assignments; every change is in the
-- audit log. Removing an employee leaves their consultants unassigned.
--
-- Only the API (service role) reads or writes it: RLS on, no policies, and no
-- table permissions for the browser roles.

create table if not exists public.consultant_assignments (
  consultant_id uuid primary key references public.profiles (id) on delete cascade,
  recruiter_id  uuid not null references public.employees (user_id) on delete cascade,
  assigned_by   uuid references auth.users (id) on delete set null,
  assigned_at   timestamptz not null default now()
);

create index if not exists consultant_assignments_recruiter_idx on public.consultant_assignments (recruiter_id);

alter table public.consultant_assignments enable row level security;
revoke all on public.consultant_assignments from anon, authenticated;
