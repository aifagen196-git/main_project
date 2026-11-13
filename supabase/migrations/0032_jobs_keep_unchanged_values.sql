-- Stop the jobs table from filling up with old copies of descriptions.
--
-- Every collector run saves every job it finds again (an upsert that sets
-- every column), mostly to move last_seen forward. Postgres stores long
-- values (description, profile, the skills arrays) in a separate TOAST table,
-- and a value sent by the client is always stored again even when it is
-- identical, leaving the old copy as dead space. Over a few weeks that was
-- about 3 million writes and deletes in the jobs TOAST table, and the table
-- grew to roughly twice its live size.
--
-- When an incoming value equals the stored one, this trigger puts the stored
-- value back into the new row. Postgres then keeps the existing TOAST data
-- instead of writing a new copy. Changed values are saved as before.
--
-- Trigger order is alphabetical, so this runs after jobs_cap_description and
-- compares the already-capped description.

create or replace function public.jobs_keep_unchanged_values()
returns trigger
language plpgsql
as $$
begin
  if new.description is not distinct from old.description then
    new.description := old.description;
  end if;
  if new.profile is not distinct from old.profile then
    new.profile := old.profile;
  end if;
  if new.skills is not distinct from old.skills then
    new.skills := old.skills;
  end if;
  if new.skills_required is not distinct from old.skills_required then
    new.skills_required := old.skills_required;
  end if;
  if new.skills_preferred is not distinct from old.skills_preferred then
    new.skills_preferred := old.skills_preferred;
  end if;
  return new;
end;
$$;

drop trigger if exists jobs_keep_unchanged_values on public.jobs;
create trigger jobs_keep_unchanged_values
  before update on public.jobs
  for each row execute function public.jobs_keep_unchanged_values();
