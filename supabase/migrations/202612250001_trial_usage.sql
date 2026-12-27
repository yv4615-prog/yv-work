-- Free-trial usage per caller number (Roni extension 1).
-- Until this migration is applied in the hosted Supabase project, the
-- server falls back to memory_facts rows with category='trial_usage'.
create table if not exists public.trial_usage (
  phone text primary key,
  used_seconds integer not null default 0,
  welcomed boolean not null default false,
  warned boolean not null default false,
  subscribed boolean not null default false,
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.trial_usage enable row level security;
revoke all on table public.trial_usage from anon, authenticated;
grant all privileges on table public.trial_usage to service_role;
