-- ─── Food Quality: discretionary calorie targets and classifications ──────
-- Additive only: five new tables, nothing existing is altered. Safe to
-- re-run. See docs/FOOD_QUALITY.md.
--
-- Nothing reads or writes these tables until FOOD_QUALITY_ENABLED is set
-- (src/lib/food-quality/flags.ts). Every table has RLS enabled and no
-- policies: like the Guidance tables (0068), they're reached only through
-- the service client, after the app's own permission checks.
--
-- Every table names its tracked person the way 0069 does: an
-- adults_contact_id or a gym_client_id, with a check that exactly one is
-- set.
--
-- A meal's calories, foods and photo stay in meal_logs. These tables hold
-- only what classifying it adds.

-- ─── 1. Targets, with their history ────────────────────────────────────────
-- One row per stretch of time with one setting. A change closes the open
-- row and adds another, and rows are never edited or deleted, so this is
-- also the audit trail: who set what, when, and until when.

create table if not exists food_quality_goals (
  id uuid primary key default gen_random_uuid(),
  adults_contact_id uuid references adults_contacts (id) on delete cascade,
  gym_client_id uuid references gym_clients (id) on delete cascade,

  -- Kept when tracking is switched off, so switching it on again restores it.
  -- "Off" is enabled = false, never a target of 0.
  target_percentage numeric(4, 1) not null check (target_percentage >= 1 and target_percentage <= 100),
  enabled boolean not null default true,
  -- Coach clients only: may the client change the percentage?
  client_can_edit boolean not null default true,

  -- self: an account holder tracking themselves. person: the tracked person,
  -- in their own session or on WhatsApp. caregiver, coach: on their behalf.
  set_by text not null check (set_by in ('self', 'person', 'caregiver', 'coach')),
  set_by_profile_id uuid references profiles (id) on delete set null,
  origin text not null default 'individual' check (origin in ('individual', 'coach_default', 'bulk')),

  -- Local dates in the person's timezone; effective_to is exclusive. Equal
  -- dates mean it was replaced the day it was set, so it never applied, but
  -- stays in the history.
  effective_from date not null,
  effective_to date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint food_quality_goals_one_subject check (num_nonnulls(adults_contact_id, gym_client_id) = 1),
  constraint food_quality_goals_range check (effective_to is null or effective_to >= effective_from)
);

create unique index if not exists food_quality_goals_one_open_adults_idx on food_quality_goals (adults_contact_id) where adults_contact_id is not null and effective_to is null;
create unique index if not exists food_quality_goals_one_open_gym_idx on food_quality_goals (gym_client_id) where gym_client_id is not null and effective_to is null;
create index if not exists food_quality_goals_adults_idx on food_quality_goals (adults_contact_id, effective_from desc) where adults_contact_id is not null;
create index if not exists food_quality_goals_gym_idx on food_quality_goals (gym_client_id, effective_from desc) where gym_client_id is not null;

alter table food_quality_goals enable row level security;

comment on table food_quality_goals is
  'Discretionary calorie targets with effective dates. Append-only apart from closing the open row, so it doubles as the audit history.';

-- ─── 2. A coach's default for new clients ──────────────────────────────────
-- Copied into food_quality_goals when a client is added. Changing it later
-- changes nobody's target.

create table if not exists food_quality_coach_defaults (
  coach_profile_id uuid primary key references profiles (id) on delete cascade,
  target_percentage numeric(4, 1) not null check (target_percentage >= 1 and target_percentage <= 100),
  enabled boolean not null default true,
  client_can_edit boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table food_quality_coach_defaults enable row level security;

comment on table food_quality_coach_defaults is
  'The target a coach gives new clients. Applied once, when the client is added; never changes an existing target.';

-- ─── 3. One classification per meal ────────────────────────────────────────

create table if not exists food_quality_analyses (
  -- One row per meal, so a repeated WhatsApp delivery can't add a second.
  meal_log_id uuid primary key references meal_logs (id) on delete cascade,
  adults_contact_id uuid references adults_contacts (id) on delete cascade,
  gym_client_id uuid references gym_clients (id) on delete cascade,

  -- The framework it was classified with. Never rewritten by a framework
  -- change; only by editing the meal, or a backfill told to reclassify.
  framework_version text not null,

  classification text not null check (classification in ('WHOLE_FOOD', 'TRADITIONAL_PREPARATION', 'FUNCTIONAL_PROCESSED', 'DISCRETIONARY', 'MIXED', 'UNKNOWN')),
  total_kcal integer not null check (total_kcal >= 0),
  discretionary_kcal integer not null check (discretionary_kcal >= 0),
  -- Calories that might count and aren't settled. Never part of
  -- discretionary_kcal.
  unknown_kcal integer not null check (unknown_kcal >= 0),
  -- NOVA 4, and calories whose NOVA group isn't known.
  upf_kcal integer not null check (upf_kcal >= 0),
  nova_unknown_kcal integer not null default 0 check (nova_unknown_kcal >= 0),
  alcohol_kcal integer not null default 0 check (alcohol_kcal >= 0),

  confidence text not null check (confidence in ('HIGH', 'MEDIUM', 'LOW')),
  source text not null check (source in ('NONE', 'AI', 'REFERENCE', 'SAVED_RULE', 'USER_CONFIRMED', 'USER_CORRECTED', 'COACH_CORRECTED')),
  reason text not null,
  -- Each food: name, kcal, NOVA group, category, discretionary kind and
  -- kcal, unknown kcal, confidence, source, reason.
  components jsonb not null,

  -- The first classification, before anyone answered or corrected. Written
  -- once.
  original jsonb not null,
  -- Words from the person's message that bear on how the food was made
  -- ("homemade", a chain's name). Never the message itself.
  said_cues text,
  -- The one question asked about this meal, and how it ended.
  question jsonb,
  question_status text not null default 'none' check (question_status in ('none', 'open', 'answered', 'skipped')),
  answers jsonb not null default '[]'::jsonb,

  review_status text not null default 'not_needed' check (review_status in ('not_needed', 'unreviewed', 'reviewed')),
  reviewed_by_profile_id uuid references profiles (id) on delete set null,
  reviewed_at timestamptz,

  input_hash text not null,
  trigger text not null check (trigger in ('ingestion', 'correction', 'answer', 'override', 'reviewer_edit', 'backfill')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint food_quality_analyses_one_subject check (num_nonnulls(adults_contact_id, gym_client_id) = 1),
  constraint food_quality_analyses_within_total check (
    discretionary_kcal + unknown_kcal <= total_kcal and upf_kcal + nova_unknown_kcal <= total_kcal and alcohol_kcal <= total_kcal
  )
);

create index if not exists food_quality_analyses_adults_idx on food_quality_analyses (adults_contact_id) where adults_contact_id is not null;
create index if not exists food_quality_analyses_gym_idx on food_quality_analyses (gym_client_id) where gym_client_id is not null;
create index if not exists food_quality_analyses_review_idx on food_quality_analyses (gym_client_id) where review_status = 'unreviewed';

alter table food_quality_analyses enable row level security;

comment on table food_quality_analyses is
  'How each meal counts towards the discretionary budget. A meal without a row is unclassified, never zero. Deleted with the meal.';

-- ─── 4. Corrections ────────────────────────────────────────────────────────
-- Append-only. The latest one per meal and food applies.

create table if not exists food_quality_overrides (
  id uuid primary key default gen_random_uuid(),
  meal_log_id uuid not null references meal_logs (id) on delete cascade,
  adults_contact_id uuid references adults_contacts (id) on delete cascade,
  gym_client_id uuid references gym_clients (id) on delete cascade,

  component_key text not null,
  food_name text not null,
  -- { category, discretionaryType, novaGroup, discretionaryCalories, ... }
  original jsonb not null,
  category text not null check (category in ('WHOLE_FOOD', 'TRADITIONAL_PREPARATION', 'FUNCTIONAL_PROCESSED', 'DISCRETIONARY', 'MIXED')),
  discretionary_type text check (discretionary_type in ('sugary_beverages', 'desserts_sweets', 'packaged_snacks', 'fast_food', 'fried_snacks', 'industrial_convenience', 'alcohol', 'other')),
  nova_group smallint check (nova_group between 1 and 4),
  discretionary_share numeric(4, 3) check (discretionary_share >= 0 and discretionary_share <= 1),

  changed_by text not null check (changed_by in ('self', 'person', 'caregiver', 'coach')),
  changed_by_profile_id uuid references profiles (id) on delete set null,
  reason text check (char_length(reason) <= 500),
  applies_to_future boolean not null default false,
  created_at timestamptz not null default now(),

  constraint food_quality_overrides_one_subject check (num_nonnulls(adults_contact_id, gym_client_id) = 1)
);

create index if not exists food_quality_overrides_meal_idx on food_quality_overrides (meal_log_id, created_at desc);
create index if not exists food_quality_overrides_adults_idx on food_quality_overrides (adults_contact_id, created_at desc) where adults_contact_id is not null;
create index if not exists food_quality_overrides_gym_idx on food_quality_overrides (gym_client_id, created_at desc) where gym_client_id is not null;

alter table food_quality_overrides enable row level security;

comment on table food_quality_overrides is
  'Every correction to a classification: what it was, what it became, who changed it and why. Never edited.';

-- ─── 5. Foods confirmed for one person ─────────────────────────────────────
-- A coach's rule for one client never applies to another.

create table if not exists food_quality_food_rules (
  id uuid primary key default gen_random_uuid(),
  adults_contact_id uuid references adults_contacts (id) on delete cascade,
  gym_client_id uuid references gym_clients (id) on delete cascade,

  -- The food's name, normalised (foodKey in packages/dashboard-core).
  food_key text not null,
  display_name text not null,
  brand text,
  variant text,
  preparation text check (preparation in ('homemade', 'restaurant', 'fast_food_chain', 'packaged')),
  country text,

  category text not null check (category in ('WHOLE_FOOD', 'TRADITIONAL_PREPARATION', 'FUNCTIONAL_PROCESSED', 'DISCRETIONARY', 'MIXED')),
  discretionary_type text check (discretionary_type in ('sugary_beverages', 'desserts_sweets', 'packaged_snacks', 'fast_food', 'fried_snacks', 'industrial_convenience', 'alcohol', 'other')),
  nova_group smallint check (nova_group between 1 and 4),
  discretionary_share numeric(4, 3) check (discretionary_share >= 0 and discretionary_share <= 1),

  -- learning: the same answer has been given, but not often enough to stop
  -- asking. active: used without asking. ended: switched off, kept.
  status text not null default 'active' check (status in ('learning', 'active', 'ended')),
  confirmations integer not null default 1 check (confirmations >= 1),
  -- For a rule learnt from answers: the question and the option given.
  question_id text,
  option_id text,

  source text not null check (source in ('answer', 'correction')),
  set_by text not null check (set_by in ('self', 'person', 'caregiver', 'coach')),
  set_by_profile_id uuid references profiles (id) on delete set null,
  last_confirmed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint food_quality_food_rules_one_subject check (num_nonnulls(adults_contact_id, gym_client_id) = 1)
);

create unique index if not exists food_quality_food_rules_adults_key
  on food_quality_food_rules (adults_contact_id, food_key, coalesce(brand, ''), coalesce(variant, ''), coalesce(preparation, ''))
  where adults_contact_id is not null and status <> 'ended';
create unique index if not exists food_quality_food_rules_gym_key
  on food_quality_food_rules (gym_client_id, food_key, coalesce(brand, ''), coalesce(variant, ''), coalesce(preparation, ''))
  where gym_client_id is not null and status <> 'ended';

alter table food_quality_food_rules enable row level security;

comment on table food_quality_food_rules is
  'Foods a person, or their coach for them, has confirmed, so the same food is not asked about again. Applies to that person only.';
