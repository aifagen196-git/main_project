-- Staff portal, part 3: messaging between employees and admins (direct chats
-- and groups), with file attachments. Customer support chats reuse the same
-- tables later (kind = 'support').
--
-- Only the backend (service role) reads or writes these: RLS is on and there
-- are no policies. Plain tables and SQL only, so they move to a self-hosted
-- Postgres unchanged.

create table if not exists public.chat_conversations (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('direct', 'group', 'support')),
  title           text check (title is null or length(title) between 1 and 80),
  -- Direct chats: "<smaller uuid>:<larger uuid>", so a pair has one chat.
  direct_key      text unique,
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);

create index if not exists chat_conversations_last_idx on public.chat_conversations (last_message_at desc);

create table if not exists public.chat_members (
  conversation_id uuid not null references public.chat_conversations (id) on delete cascade,
  user_id         uuid not null references auth.users (id) on delete cascade,
  role            text not null default 'member' check (role in ('owner', 'member')),
  joined_at       timestamptz not null default now(),
  -- Highest message id this member has seen (unread = messages above it).
  last_read_id    bigint not null default 0,
  primary key (conversation_id, user_id)
);

create index if not exists chat_members_user_idx on public.chat_members (user_id);

create table if not exists public.chat_messages (
  id              bigint generated always as identity primary key,
  conversation_id uuid not null references public.chat_conversations (id) on delete cascade,
  sender_id       uuid references auth.users (id) on delete set null,
  body            text check (body is null or length(body) <= 4000),
  -- { path, name, size, type } of a file in the private chat-files bucket.
  attachment      jsonb,
  created_at      timestamptz not null default now(),
  edited_at       timestamptz,
  deleted_at      timestamptz,
  check (body is not null or attachment is not null or deleted_at is not null)
);

create index if not exists chat_messages_conv_idx on public.chat_messages (conversation_id, id desc);

alter table public.chat_conversations enable row level security;
alter table public.chat_members enable row level security;
alter table public.chat_messages enable row level security;

-- Attachments: private bucket, 10 MB per file; the backend hands out
-- short-lived signed links to members only.
insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-files', 'chat-files', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = 10485760;
