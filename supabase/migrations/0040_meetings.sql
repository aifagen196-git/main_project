-- Staff meetings: scheduled calls between employees and admins.
--
-- A meeting has a join link: either created automatically as a Google Meet
-- through the Google Calendar API (provider 'google_meet', google_event_id
-- set; Google also emails the invitations), or pasted by the organizer
-- (provider 'link', e.g. an existing Meet, Zoom or Teams link).
--
-- Only the backend (service role) reads or writes these tables: RLS is on
-- and there are no policies. Plain SQL, so they move to a self-hosted
-- Postgres unchanged.

create table if not exists public.meetings (
  id              uuid primary key default gen_random_uuid(),
  title           text not null check (length(title) between 1 and 120),
  description     text check (description is null or length(description) <= 2000),
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  join_url        text check (join_url is null or length(join_url) <= 500),
  provider        text not null default 'link' check (provider in ('link', 'google_meet')),
  google_event_id text,
  organizer_id    uuid references auth.users (id) on delete set null,
  status          text not null default 'scheduled' check (status in ('scheduled', 'cancelled')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (ends_at > starts_at)
);

create index if not exists meetings_starts_idx on public.meetings (starts_at);

create table if not exists public.meeting_attendees (
  meeting_id  uuid not null references public.meetings (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  response    text not null default 'pending' check (response in ('pending', 'accepted', 'declined')),
  primary key (meeting_id, user_id)
);

create index if not exists meeting_attendees_user_idx on public.meeting_attendees (user_id);

alter table public.meetings enable row level security;
alter table public.meeting_attendees enable row level security;
