-- Announcements (admins -> staff, customers or everyone) and voice/video
-- calls between staff (WebRTC; the API only passes the connection messages).
-- Only the API (service role) reads or writes these: RLS on, no policies.

-- ---------------------------------------------------------------- announcements
create table if not exists public.announcements (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (length(title) between 1 and 140),
  body        text not null check (length(body) between 1 and 5000),
  audience    text not null check (audience in ('staff', 'customers', 'everyone')),
  pinned      boolean not null default false,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz,
  expires_at  timestamptz
);
create index if not exists announcements_created_idx on public.announcements (created_at desc);

create table if not exists public.announcement_reads (
  announcement_id uuid not null references public.announcements (id) on delete cascade,
  user_id         uuid not null references auth.users (id) on delete cascade,
  read_at         timestamptz not null default now(),
  primary key (announcement_id, user_id)
);
create index if not exists announcement_reads_user_idx on public.announcement_reads (user_id);

alter table public.announcements enable row level security;
alter table public.announcement_reads enable row level security;

-- ---------------------------------------------------------------- calls
create table if not exists public.calls (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.chat_conversations (id) on delete cascade,
  started_by      uuid references auth.users (id) on delete set null,
  media           text not null check (media in ('audio', 'video')),
  status          text not null default 'ringing' check (status in ('ringing', 'active', 'ended')),
  created_at      timestamptz not null default now(),
  answered_at     timestamptz,
  ended_at        timestamptz,
  ended_reason    text
);
create index if not exists calls_conversation_idx on public.calls (conversation_id, created_at desc);
create index if not exists calls_open_idx on public.calls (status) where status <> 'ended';

create table if not exists public.call_participants (
  call_id    uuid not null references public.calls (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  state      text not null default 'ringing' check (state in ('ringing', 'joined', 'left', 'declined', 'missed')),
  joined_at  timestamptz,
  left_at    timestamptz,
  last_seen  timestamptz,
  primary key (call_id, user_id)
);
create index if not exists call_participants_user_idx on public.call_participants (user_id, state);

-- Connection messages (offer / answer / ICE candidates), encrypted by the API
-- and deleted when the call ends.
create table if not exists public.call_signals (
  id         bigint generated always as identity primary key,
  call_id    uuid not null references public.calls (id) on delete cascade,
  from_user  uuid not null,
  to_user    uuid not null,
  kind       text not null check (kind in ('offer', 'answer', 'ice', 'bye')),
  payload    text not null check (length(payload) <= 60000),
  created_at timestamptz not null default now()
);
create index if not exists call_signals_to_idx on public.call_signals (call_id, to_user, id);

alter table public.calls enable row level security;
alter table public.call_participants enable row level security;
alter table public.call_signals enable row level security;
