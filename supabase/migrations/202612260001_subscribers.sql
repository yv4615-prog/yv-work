-- Subscribers for Roni (extension 1), 15 NIS/month plan.
-- A subscriber row means the phone number is exempt from the 10-minute
-- free-trial limit (the trial record's `subscribed` flag is synced by the
-- server when a subscriber is added/removed).
-- Until this migration is applied in the hosted Supabase project, the
-- server falls back to memory_facts rows with category='subscriber'
-- (same fallback pattern as trial_usage).
create table if not exists public.subscribers (
  phone text primary key,
  status text not null default 'active' check (status in ('active', 'inactive')),
  added_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  notes text not null default '',
  source text not null default ''
);

alter table public.subscribers enable row level security;
revoke all on table public.subscribers from anon, authenticated;
grant all privileges on table public.subscribers to service_role;
