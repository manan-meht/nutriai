#!/usr/bin/env bash
# Applies migration 0072 to a throwaway local Postgres and checks the rules
# it is meant to enforce. Never touches a real database: it starts its own
# server in a temporary folder and deletes it afterwards.
#
#   scripts/food-quality/verify-migration.sh
#
# Needs initdb, pg_ctl and psql (brew install postgresql@17).
set -euo pipefail
export LC_ALL=C

root="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
trap 'pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

initdb -D "$work/data" -E UTF8 --no-locale -U postgres --auth=trust >/dev/null
pg_ctl -D "$work/data" -o "-k $work -c listen_addresses=''" -l "$work/log" -w start >/dev/null
q() { psql -h "$work" -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

# Just enough of the existing schema for the foreign keys.
q <<'SQL'
create role anon; create role authenticated; create role service_role bypassrls;
create table profiles (id uuid primary key default gen_random_uuid());
create table adults_contacts (id uuid primary key default gen_random_uuid());
create table gym_clients (id uuid primary key default gen_random_uuid());
create table meal_logs (id uuid primary key default gen_random_uuid(), adults_contact_id uuid, client_id uuid);
SQL

q -f "$root/supabase/migrations/0072_food_quality.sql"
q -f "$root/supabase/migrations/0072_food_quality.sql" 2>/dev/null
echo "ok   applies, and applies twice"

fails() { # description, SQL
  if q -c "$2" >/dev/null 2>&1; then echo "FAIL $1"; exit 1; fi
  echo "ok   $1"
}
works() {
  if ! q -c "$2" >/dev/null 2>"$work/err"; then echo "FAIL $1"; cat "$work/err"; exit 1; fi
  echo "ok   $1"
}

q <<'SQL'
insert into profiles values ('00000000-0000-0000-0000-0000000000c1');
insert into adults_contacts values ('00000000-0000-0000-0000-0000000000a1');
insert into gym_clients values ('00000000-0000-0000-0000-0000000000b1');
insert into meal_logs (id, adults_contact_id) values ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1');
SQL
A="'00000000-0000-0000-0000-0000000000a1'"; B="'00000000-0000-0000-0000-0000000000b1'"; M="'00000000-0000-0000-0000-0000000000d1'"
goal="insert into food_quality_goals (adults_contact_id, target_percentage, set_by, effective_from"
works "a 10% target" "$goal) values ($A, 10, 'self', '2027-01-01')"
fails "a second open target for the same person" "$goal) values ($A, 15, 'self', '2027-01-02')"
works "a target closed and replaced the same day stays in the history" "update food_quality_goals set effective_to = '2027-01-01'; $goal) values ($A, 15, 'self', '2027-01-01')"
fails "a 0% target" "$goal, effective_to) values ($A, 0, 'self', '2026-01-01', '2026-02-01')"
fails "a target over 100%" "$goal, effective_to) values ($A, 100.5, 'self', '2026-01-01', '2026-02-01')"
fails "a target that ends before it starts" "$goal, effective_to) values ($A, 10, 'self', '2026-02-01', '2026-01-01')"
fails "a target for two people at once" "insert into food_quality_goals (adults_contact_id, gym_client_id, target_percentage, set_by, effective_from) values ($A, $B, 10, 'self', '2027-01-01')"
fails "a target for nobody" "insert into food_quality_goals (target_percentage, set_by, effective_from) values (10, 'self', '2027-01-01')"

analysis() { echo "insert into food_quality_analyses (meal_log_id, adults_contact_id, framework_version, classification, total_kcal, discretionary_kcal, unknown_kcal, upf_kcal, confidence, source, reason, components, original, input_hash, trigger) values ($M, $A, '1.0', 'MIXED', $1, $2, $3, $4, 'HIGH', 'REFERENCE', 'r', '[]', '{}', 'h', 'ingestion')"; }
fails "discretionary calories above the total" "$(analysis 500 600 0 0)"
fails "discretionary plus unknown above the total" "$(analysis 500 300 300 0)"
works "a classified meal" "$(analysis 500 100 50 100)"
fails "a second classification of the same meal" "$(analysis 500 100 50 100)"

rule="insert into food_quality_food_rules (gym_client_id, food_key, display_name, category, source, set_by, preparation) values ($B, 'pizza', 'Pizza', 'TRADITIONAL_PREPARATION', 'answer', 'person',"
works "a saved food" "$rule 'homemade')"
works "the same food, made differently" "$rule null)"
fails "the same saved food twice" "$rule null)"
works "a correction" "insert into food_quality_overrides (meal_log_id, adults_contact_id, component_key, food_name, original, category, changed_by) values ($M, $A, 'pizza', 'Pizza', '{}', 'DISCRETIONARY', 'coach')"

q -c "grant usage on schema public to anon, authenticated; grant select on all tables in schema public to anon, authenticated"
for role in anon authenticated; do
  for t in food_quality_goals food_quality_coach_defaults food_quality_analyses food_quality_overrides food_quality_food_rules; do
    [ "$(q -c "set role $role; select count(*) from $t")" = 0 ] || { echo "FAIL $role can read $t"; exit 1; }
  done
  echo "ok   $role reads nothing from any of the five tables"
done

q -c "delete from meal_logs where id = $M"
[ "$(q -c "select (select count(*) from food_quality_analyses) + (select count(*) from food_quality_overrides)")" = 0 ] || { echo "FAIL a deleted meal left rows behind"; exit 1; }
echo "ok   deleting a meal deletes its classification"
echo "All checks passed."
