-- Customer support chat: one conversation per customer with the admin team,
-- in the chat tables from 0038 (kind = 'support').
--
-- Support conversations have no chat_members rows: the customer reaches
-- theirs through customer_id, admins through the support inbox. So the staff
-- messaging API (which works from chat_members) never sees them.
--
-- Read markers live on the conversation: customer_read_id for the customer,
-- staff_read_id shared by the whole support team (one inbox).

alter table public.chat_conversations
  add column if not exists customer_id      uuid references auth.users (id) on delete cascade,
  add column if not exists status           text not null default 'open',
  add column if not exists assigned_to      uuid references auth.users (id) on delete set null,
  add column if not exists customer_read_id bigint not null default 0,
  add column if not exists staff_read_id    bigint not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'chat_conversations_status_check') then
    alter table public.chat_conversations
      add constraint chat_conversations_status_check check (status in ('open', 'closed'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chat_conversations_support_customer_check') then
    alter table public.chat_conversations
      add constraint chat_conversations_support_customer_check check (kind <> 'support' or customer_id is not null);
  end if;
end $$;

create unique index if not exists chat_conversations_support_customer_idx
  on public.chat_conversations (customer_id) where kind = 'support';

create index if not exists chat_conversations_support_inbox_idx
  on public.chat_conversations (status, last_message_at desc) where kind = 'support';
