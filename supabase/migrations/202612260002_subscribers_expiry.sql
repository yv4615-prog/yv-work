-- Subscriber validity: one month + payment status (2026-12-26).
-- Run in the Supabase SQL editor (project chaim-voicemail / Roni).
-- Safe to run twice: every statement is IF NOT EXISTS.
-- Until this runs, the server falls back to memory_facts rows
-- (category='subscriber'), which store the same fields as JSON.
-- (Includes the base table, so this file alone is enough on a fresh project.)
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

alter table public.subscribers
  add column if not exists starts_at timestamptz,
  add column if not exists expires_at timestamptz,
  add column if not exists payment_status text not null default 'manual'
    check (payment_status in ('manual', 'paid', 'failed', 'cancelled')),
  add column if not exists last_payment_at timestamptz,
  add column if not exists last_payment_failure_at timestamptz;

-- Backfill rows added before the one-month rule: they keep their
-- original add date as the start, and expire one month after it.
-- (Rows already past that date lapse on the next call until renewed.)
update public.subscribers
  set starts_at = coalesce(starts_at, added_at),
      expires_at = coalesce(expires_at, added_at + interval '1 month')
  where starts_at is null or expires_at is null;
