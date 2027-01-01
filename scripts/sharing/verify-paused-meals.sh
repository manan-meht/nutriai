#!/usr/bin/env bash
# Checks migration 0073 on a throwaway local Postgres: who can read which
# meals, querying the database directly, while sharing is paused and after.
# Never touches a real database: it starts its own server in a temporary
# folder and deletes it afterwards. All the people and meals are made up.
#
#   scripts/sharing/verify-paused-meals.sh
#
# Needs initdb, pg_ctl and psql (brew install postgresql@17), and npm
# packages installed.
set -euo pipefail
export LC_ALL=C

root="$(cd "$(dirname "$0")/../.." && pwd)"
migration="$root/supabase/migrations/0073_hide_paused_meals.sql"
# Short, because a socket path has a length limit.
work="$(mktemp -d /tmp/pause.XXXXXX)"
trap 'pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

initdb -D "$work/data" -E UTF8 --no-locale -U postgres --auth=trust >/dev/null
pg_ctl -D "$work/data" -o "-k $work -c listen_addresses=''" -l "$work/log" -w start >/dev/null
q() { psql -h "$work" -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

# The tables involved, with production's own access rules as they were read
# on 2027-01-01. As on Supabase, the tables belong to a role that isn't a
# superuser.
q <<'SQL'
create role anon; create role authenticated; create role service_role bypassrls;
create role owner_role bypassrls; grant owner_role to postgres;
create schema auth; grant usage on schema auth to public;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant create on schema public to owner_role; grant create on database postgres to owner_role;
set role owner_role;
create table adults_contacts (id uuid primary key default gen_random_uuid(), caregiver_id uuid, full_name text,
  relationship_type text not null default 'family_caregiver' check (relationship_type in ('self', 'family_caregiver')));
create table gym_clients (id uuid primary key default gen_random_uuid(), trainer_id uuid, full_name text);
create table end_user_access_settings (contact_id uuid primary key, contact_type text not null check (contact_type in ('adults', 'gym')), paused_at timestamptz);
create table meal_logs (id uuid primary key default gen_random_uuid(), label text, trainer_id uuid, kcal int default 100, logged_at timestamptz,
  adults_contact_id uuid references adults_contacts (id) on delete cascade, client_id uuid references gym_clients (id) on delete cascade);
create table todays_focus_recommendations (id uuid primary key default gen_random_uuid(), contact_id uuid, contact_type text, message_text text, created_at timestamptz not null default now());
alter table adults_contacts enable row level security;
alter table gym_clients enable row level security;
alter table end_user_access_settings enable row level security;
alter table meal_logs enable row level security;
alter table todays_focus_recommendations enable row level security;
create policy "Trainers view client meals" on meal_logs for select using (trainer_id = auth.uid());
create policy "Caregivers manage their contacts" on adults_contacts for all using (caregiver_id = auth.uid());
create policy "Trainers manage own clients" on gym_clients for all using (trainer_id = auth.uid()) with check (trainer_id = auth.uid());
create policy "contact/client owners can access their todays focus" on todays_focus_recommendations for all using (
  (contact_type = 'adults_contact' and exists (select 1 from adults_contacts c where c.id = contact_id and c.caregiver_id = auth.uid()))
  or (contact_type = 'gym_client' and exists (select 1 from gym_clients c where c.id = contact_id and c.trainer_id = auth.uid())));
grant all on all tables in schema public to anon, authenticated, service_role;

-- caregiver 1: Mum (paused), Dad (never paused), and themselves.
-- coach 2: Client (paused), Other (resumed). coach 3: one client of their own.
insert into adults_contacts (id, caregiver_id, full_name, relationship_type) values
  ('a0000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000000', 'Mum', 'family_caregiver'),
  ('a0000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000000', 'Dad', 'family_caregiver'),
  ('a0000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000000', 'Me', 'self');
insert into gym_clients (id, trainer_id, full_name) values
  ('c0000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000000', 'Client'),
  ('c0000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000000', 'Other'),
  ('c0000000-0000-0000-0000-000000000003', '30000000-0000-0000-0000-000000000000', 'Theirs');
insert into end_user_access_settings values
  ('a0000000-0000-0000-0000-000000000001', 'adults', '2026-12-10T12:00:00.000Z'),
  ('a0000000-0000-0000-0000-000000000003', 'adults', '2026-12-10T12:00:00.000Z'),
  ('c0000000-0000-0000-0000-000000000001', 'gym', '2026-12-10T12:00:00.000Z'),
  ('c0000000-0000-0000-0000-000000000002', 'gym', null);
insert into meal_logs (label, trainer_id, logged_at, adults_contact_id, client_id)
select p.name || ' ' || t.label, p.owner, t.at, p.contact, p.client
from (values
  ('Mum', '10000000-0000-0000-0000-000000000000'::uuid, 'a0000000-0000-0000-0000-000000000001'::uuid, null::uuid),
  ('Dad', '10000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000002', null),
  ('Me', '10000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000003', null),
  ('Client', '20000000-0000-0000-0000-000000000000', null, 'c0000000-0000-0000-0000-000000000001'),
  ('Other', '20000000-0000-0000-0000-000000000000', null, 'c0000000-0000-0000-0000-000000000002'),
  ('Theirs', '30000000-0000-0000-0000-000000000000', null, 'c0000000-0000-0000-0000-000000000003')) p (name, owner, contact, client),
  (values ('before', '2026-12-10T11:59:59.999Z'::timestamptz), ('exact', '2026-12-10T12:00:00Z'), ('after', '2026-12-12T08:00:00Z'), ('undated', null)) t (label, at);
insert into todays_focus_recommendations (contact_id, contact_type, message_text, created_at) values
  ('a0000000-0000-0000-0000-000000000001', 'adults_contact', 'Mum before', '2026-12-09T03:00:00Z'),
  ('a0000000-0000-0000-0000-000000000001', 'adults_contact', 'Mum during', '2026-12-12T03:00:00Z'),
  ('c0000000-0000-0000-0000-000000000001', 'gym_client', 'Client before', '2026-12-09T03:00:00Z'),
  ('c0000000-0000-0000-0000-000000000001', 'gym_client', 'Client during', '2026-12-12T03:00:00Z');
SQL

caregiver=10000000-0000-0000-0000-000000000000
coach=20000000-0000-0000-0000-000000000000
coach3=30000000-0000-0000-0000-000000000000

as() { # account, SQL: run it the way the API does for that signed-in account
  q -c "set role authenticated" -c "set request.jwt.claim.sub = '$1'" -c "$2"
}
is() { # description, expected, got
  if [ "$2" != "$3" ]; then printf 'FAIL %s\n  expected: %s\n  got:      %s\n' "$1" "$2" "$3"; exit 1; fi
  echo "ok   $1"
}
refused() { # description, the reason expected, account, SQL
  if as "$3" "$4" >/dev/null 2>"$work/err"; then echo "FAIL $1: it was allowed"; exit 1; fi
  if ! grep -q "$2" "$work/err"; then echo "FAIL $1: refused for another reason"; cat "$work/err"; exit 1; fi
  echo "ok   refused: $1"
}
meals() { as "$1" "select coalesce(string_agg(label, ', ' order by label), 'none') from meal_logs where label like '$2%'"; }
focus() { as "$1" "select coalesce(string_agg(message_text, ', ' order by message_text), 'none') from todays_focus_recommendations"; }
pause() { q -c "update end_user_access_settings set paused_at = $2 where contact_id = '$1'"; }
mum=a0000000-0000-0000-0000-000000000001; me=a0000000-0000-0000-0000-000000000003
client=c0000000-0000-0000-0000-000000000001
all() { echo "$1 after, $1 before, $1 exact, $1 undated"; }

echo "Before the migration"
is "the gap is real: a caregiver reads a paused person's new meals" "$(all Mum)" "$(meals $caregiver Mum)"
is "and a coach reads a paused client's" "$(all Client)" "$(meals $coach Client)"

q -1 -c "set role owner_role" -f "$migration" 2>/dev/null
q -1 -c "set role owner_role" -f "$migration" 2>/dev/null
echo "After it"
echo "ok   applies, and applies twice"

is "caregiver, paused: only meals from before" "Mum before" "$(meals $caregiver Mum)"
is "coach, paused: only meals from before" "Client before" "$(meals $coach Client)"
is "totals leave them out too" "100" "$(as $caregiver "select sum(kcal) from meal_logs where adults_contact_id = '$mum'")"
is "asking for one by its id finds nothing" "0" "$(as $caregiver "select count(*) from meal_logs where id = '$(q -c "select id from meal_logs where label = 'Mum after'")'")"
is "never paused: everything" "$(all Dad)" "$(meals $caregiver Dad)"
is "resumed: everything" "$(all Other)" "$(meals $coach Other)"
is "tracking yourself, paused: everything" "$(all Me)" "$(meals $caregiver Me)"
is "another coach's clients: still nothing" "none" "$(meals $coach3 Client)"
is "another coach's own clients: untouched" "$(all Theirs)" "$(meals $coach3 Theirs)"
is "signed out: nothing, and no error" "0" "$(q -c "set role anon" -c "select count(*) from meal_logs")"
is "the server still reads everything" "24" "$(q -c "set role service_role" -c "select count(*) from meal_logs")"

is "Today's Focus made during a pause is hidden from a caregiver" "Mum before" "$(focus $caregiver)"
is "and from a coach" "Client before" "$(focus $coach)"

echo "Ways round it"
refused "marking a paused person as yourself" "violates row-level security policy" $caregiver "update adults_contacts set relationship_type = 'self' where id = '$mum'"
is "their meals stay hidden" "Mum before" "$(meals $caregiver Mum)"
as $caregiver "update adults_contacts set full_name = 'Mum!' where id = '$mum'"
is "other edits to a paused person still save" "Mum!" "$(q -c "select full_name from adults_contacts where id = '$mum'")"
as $caregiver "update adults_contacts set full_name = 'Me!' where id = '$me'"
is "as do edits to yourself, paused" "Me!" "$(q -c "select full_name from adults_contacts where id = '$me'")"
as $caregiver "update adults_contacts set relationship_type = 'self' where full_name = 'Dad'"
is "someone who hasn't paused can be marked as yourself" "self" "$(q -c "select relationship_type from adults_contacts where full_name = 'Dad'")"
as $coach "insert into adults_contacts (id, caregiver_id, full_name, relationship_type) values ('$client', '$coach', 'Decoy', 'self')"
is "a coach's made-up contact with their client's id changes nothing" "Client before" "$(meals $coach Client)"
refused "calling the lookup directly" "permission denied for schema private" $coach "select private.hidden_by_pause('$client', now())"
is "who has paused can't be read" "0" "$(as $coach "select count(*) from end_user_access_settings")"
as $coach "update end_user_access_settings set paused_at = null"
is "someone else can't end a pause" "Client before" "$(meals $coach Client)"

echo "Resuming"
pause $mum null; pause $client null
is "a caregiver sees it all, including meals logged in between" "$(all Mum)" "$(meals $caregiver Mum)"
is "so does a coach" "$(all Client)" "$(meals $coach Client)"
is "and Today's Focus" "Mum before, Mum during" "$(focus $caregiver)"

# The same answers as the app's own rule, for meals either side of a pause.
q -F '|' -c "select to_json(l)#>>'{}', to_json(p)#>>'{}', (l < p) is not true
  from (values (timestamptz '2026-12-10T12:00:00.123Z'), ('2026-12-10T17:30:00+05:30')) a(p)
  cross join lateral (select p + d * interval '1 microsecond' from unnest(array[-86400000000, -1000, -1, 0, 1, 999, 1000, 86400000000]) d) b(l)" > "$work/cases"
cat > "$work/parity.ts" <<TS
import { readFileSync } from "node:fs";
import { isHiddenByPause } from "$root/packages/nutrition-core/src/sharing";
const cases = readFileSync("$work/cases", "utf8").trim().split("\n").map((l) => l.split("|"));
for (const [logged, paused, hidden] of cases) {
  if (isHiddenByPause(logged, paused) !== (hidden === "t")) { console.error("FAIL differs from sharing.ts:", logged, paused, hidden); process.exit(1); }
}
console.log("ok   matches sharing.ts in " + cases.length + " cases, to the microsecond");
TS
(cd "$root" && npx --no-install tsx "$work/parity.ts")

echo "Speed"
pause $client "'2026-12-10T12:00:00Z'"
q -c "insert into meal_logs (label, trainer_id, logged_at, client_id) select 'bulk', '$coach', timestamptz '2026-12-01' + g * interval '1 minute', '$client' from generate_series(1, 20000) g" -c "analyze meal_logs"
ms="$(as $coach "explain (analyze, format json) select * from meal_logs where client_id in ('$client') order by logged_at desc limit 1000" | tr -d ' \n' | sed 's/.*"ExecutionTime":\([0-9]*\).*/\1/')"
if [ "$ms" -gt 1000 ]; then echo "FAIL 20,000 meals took ${ms} ms"; exit 1; fi
echo "ok   20,000 meals for one person: ${ms} ms"
echo "All checks passed."
