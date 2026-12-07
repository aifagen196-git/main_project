-- Chat security: encrypted message text, and "Linked devices".
--
-- 1. Message text is now stored encrypted by the API (services/chat/crypto.js).
--    The sealed form is longer than the text (base64 + header), so the 4000
--    character limit moves to the API and the column allows the sealed size.
--
-- 2. Two functions let the API list and end a person's sign-in sessions
--    (each signed-in browser / installed app is one session). Ending a session
--    takes effect at once: the API checks the session on every request.
--    Only the API's service role may call them.

alter table public.chat_messages drop constraint if exists chat_messages_body_check;
alter table public.chat_messages
  add constraint chat_messages_body_check check (body is null or length(body) <= 24000);

create or replace function public.auth_list_sessions(p_user uuid)
returns table (
  id           uuid,
  created_at   timestamptz,
  last_active  timestamptz,
  user_agent   text,
  ip           text,
  aal          text
)
language sql
security definer
set search_path = ''
as $$
  select s.id,
         s.created_at,
         greatest(s.updated_at, s.refreshed_at at time zone 'UTC', s.created_at) as last_active,
         s.user_agent,
         host(s.ip),
         s.aal::text
  from auth.sessions s
  where s.user_id = p_user
    and (s.not_after is null or s.not_after > now())
  order by 3 desc nulls last
  limit 50;
$$;

-- Ends sessions of p_user: just p_only when given, otherwise all of them
-- except p_keep (the device asking). Returns how many ended.
create or replace function public.auth_end_sessions(p_user uuid, p_only uuid default null, p_keep uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  delete from auth.sessions s
  where s.user_id = p_user
    and (p_only is null or s.id = p_only)
    and (p_keep is null or s.id <> p_keep);
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.auth_list_sessions(uuid) from public, anon, authenticated;
revoke all on function public.auth_end_sessions(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.auth_list_sessions(uuid) to service_role;
grant execute on function public.auth_end_sessions(uuid, uuid, uuid) to service_role;
