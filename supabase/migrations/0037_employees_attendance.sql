-- Staff portal, part 2: employees and day-level attendance.
--
-- Employees sign in with ordinary auth accounts. Accounts created for staff
-- carry raw_user_meta_data.account_type = 'staff' and get NO customer
-- profile, so they never appear among the site's users or signup counts. An
-- existing account (e.g. an admin) can also be made an employee.
--
-- Only the backend (service role) reads or writes these tables: RLS is on and
-- there are no policies.

create table if not exists public.employees (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  full_name   text not null check (length(full_name) between 1 and 120),
  email       text not null,
  job_title   text,
  department  text,
  phone       text,
  joined_on   date,
  status      text not null default 'active' check (status in ('active', 'inactive')),
  created_at  timestamptz not null default now(),
  created_by  uuid
);

create index if not exists employees_status_idx on public.employees (status);

create table if not exists public.attendance (
  employee_id uuid not null references public.employees (user_id) on delete cascade,
  day         date not null,
  status      text not null check (status in ('present', 'absent', 'half_day', 'leave', 'holiday')),
  note        text check (note is null or length(note) <= 500),
  marked_by   uuid,
  marked_at   timestamptz not null default now(),
  primary key (employee_id, day)
);

create index if not exists attendance_day_idx on public.attendance (day);

alter table public.employees enable row level security;
alter table public.attendance enable row level security;

-- Sign-up trigger (latest body: 0029): skip the customer profile for staff
-- accounts. Everything else is unchanged.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_first text := left(nullif(trim(new.raw_user_meta_data ->> 'first_name'), ''), 60);
  v_last  text := left(nullif(trim(new.raw_user_meta_data ->> 'last_name'), ''), 60);
  v_area  text := nullif(trim(new.raw_user_meta_data ->> 'area_of_interest'), '');
  v_phone text := left(nullif(trim(new.raw_user_meta_data ->> 'mobile'), ''), 20);
  v_full  text := coalesce(
    nullif(trim(concat_ws(' ', v_first, v_last)), ''),
    left(coalesce(new.raw_user_meta_data ->> 'full_name', ''), 100)
  );
begin
  if (new.raw_user_meta_data ->> 'account_type') = 'staff' then
    return new;
  end if;

  if v_area not in (
    'devops', 'supply-chain', 'ai-ml', 'data-scientist', 'data-center-technician',
    'network-engineer', 'business-analyst', 'data-analyst', 'full-stack',
    'software-engineer', 'quality-automation', 'it-support', 'sap',
    'cloud-engineer', 'data-engineer', 'bi-developer', 'java-developer',
    'dotnet-developer', 'python-developer', 'frontend-developer', 'mobile-developer',
    'cybersecurity', 'database-administrator', 'salesforce', 'servicenow', 'workday',
    'project-manager', 'product-manager', 'ui-ux-designer', 'others'
  ) then
    v_area := null;
  end if;

  insert into public.profiles
    (id, email, full_name, first_name, last_name, mobile, area_of_interest, plan, subscription_status)
  values
    (new.id, new.email, v_full, v_first, v_last, v_phone, v_area, 'none', 'inactive')
  on conflict (id) do nothing;
  return new;
end;
$$;
