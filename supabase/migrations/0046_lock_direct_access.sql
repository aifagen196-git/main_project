-- Defence in depth: browsers never talk to the database, only the API does
-- (service role). Row level security already refuses direct access to the
-- tables below; this also takes away the table permissions behind it, so one
-- mistaken policy later can't open them up.
--
-- It closes one real gap: the internal_jobs write policy let ANY admin change
-- job posts directly, without the "internal_jobs" section or two-step sign-in.
-- The API checks both. Safe to run more than once.

drop policy if exists internal_jobs_admin_write on public.internal_jobs;
revoke insert, update, delete, truncate on public.internal_jobs from anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'admins', 'admin_audit_log', 'ai_usage', 'announcements', 'announcement_reads',
    'attendance', 'call_participants', 'call_signals', 'calls', 'candidate_profiles',
    'chat_conversations', 'chat_members', 'chat_messages', 'collector_board_failures',
    'companies', 'employees', 'meeting_attendees', 'meetings'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke all on public.%I from anon, authenticated', t);
    end if;
  end loop;
end $$;

-- A trigger function: nobody needs to call it directly.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
