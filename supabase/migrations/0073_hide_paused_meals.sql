-- ─── "Pause sharing", enforced in the database too ─────────────────────────
-- The app hides meals logged while someone has sharing paused
-- (packages/nutrition-core/src/sharing.ts). But a signed-in coach or
-- caregiver can also query the database directly with their own sign-in,
-- and the rule on meal_logs only asks whose meal it is. This applies the
-- same pause there.
--
-- The rule is sharing.ts's, unchanged: while sharing is paused, what was
-- logged from that moment on is hidden. Earlier meals stay, and resuming
-- shows everything again. People tracking themselves are never hidden from
-- themselves. Change one, change both.
--
-- Additive and safe to re-run. Nothing existing is altered: the new
-- policies are RESTRICTIVE, so they can only take away from what other
-- policies allow. The server's service role isn't affected.
--
-- To undo:
--   drop policy "Hidden while sharing is paused" on meal_logs;
--   drop policy "Hidden while sharing is paused" on todays_focus_recommendations;
--   drop policy "Paused people can't be marked as self" on adults_contacts;
--   drop function private.hidden_by_pause(uuid, timestamptz);

-- Not one of the API's schemas, so nobody can call what's in it directly.
-- The policies below still can.
create schema if not exists private;

-- Runs as its owner because end_user_access_settings is closed to everyone
-- but the server. Read as the coach or caregiver it would look empty, as if
-- nobody had paused.
create or replace function private.hidden_by_pause(person uuid, happened_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.end_user_access_settings s
    where s.contact_id = person
      and s.paused_at is not null
      -- "is not true" also hides something with no time on it.
      and (happened_at < s.paused_at) is not true
      -- Only a family contact can be "self". Checking the type matters: a
      -- coach could add a family contact of their own with a client's id.
      and not (
        s.contact_type = 'adults'
        and exists (select 1 from public.adults_contacts c where c.id = person and c.relationship_type = 'self')
      )
  )
$$;

grant execute on function private.hidden_by_pause(uuid, timestamptz) to anon, authenticated;

comment on function private.hidden_by_pause(uuid, timestamptz) is
  'Whether something that happened at this time is hidden from whoever tracks this person, because they have sharing paused. Same rule as packages/nutrition-core/src/sharing.ts.';

drop policy if exists "Hidden while sharing is paused" on meal_logs;
create policy "Hidden while sharing is paused" on meal_logs
  as restrictive for select
  using (
    not private.hidden_by_pause(adults_contact_id, logged_at)
    and not private.hidden_by_pause(client_id, logged_at)
  );

-- Today's Focus is worked out from the last week's meals, and its rows keep
-- the message and the averages behind it. One made during a pause would give
-- those meals away.
drop policy if exists "Hidden while sharing is paused" on todays_focus_recommendations;
create policy "Hidden while sharing is paused" on todays_focus_recommendations
  as restrictive for select
  using (not private.hidden_by_pause(contact_id, created_at));

-- A caregiver can edit their contacts' rows, and "self" is exempt from the
-- pause, so marking someone as self would undo it. The app already refuses.
-- This is checked against the row as it was before the edit, so someone who
-- is already "self" can still be edited.
drop policy if exists "Paused people can't be marked as self" on adults_contacts;
create policy "Paused people can't be marked as self" on adults_contacts
  as restrictive for update
  using (true)
  with check (relationship_type is distinct from 'self' or not private.hidden_by_pause(id, 'infinity'));
