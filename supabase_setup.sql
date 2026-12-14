-- Database bootstrap. Safe to run repeatedly in the hosted SQL editor.
create extension if not exists pgcrypto;

create table if not exists public.conversation_logs (
  id bigint generated always as identity primary key,
  phone text not null,
  question text,
  answer text,
  model text,
  user_name text,
  user_city text,
  created_at timestamptz not null default now()
);
create index if not exists conversation_logs_phone_created_idx
  on public.conversation_logs (phone, created_at);

create table if not exists public.banned_users (
  phone text primary key,
  reason text,
  created_at timestamptz not null default now()
);

create table if not exists public.bot_sessions (
  phone text primary key,
  history jsonb not null default '[]'::jsonb,
  language text not null default 'he',
  persona text,
  user_name text,
  user_city text,
  blocked_attempts integer not null default 0,
  pending_task_flow jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.bot_settings (
  key text primary key,
  value jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.user_consent (
  phone text primary key,
  status text not null check (status in ('accepted','declined','withdrawn','withdrawal_pending')),
  updated_at timestamptz not null default now()
);

create table if not exists public.language_progress (
  phone text not null,
  language text not null default 'en',
  level text,
  mistakes jsonb not null default '{}'::jsonb,
  sessions integer not null default 0,
  lesson_index integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (phone, language)
);
alter table public.language_progress add column if not exists lesson_index integer not null default 0;

create table if not exists public.memory_facts (
  phone text not null,
  category text not null,
  fact_key text not null,
  content text not null,
  updated_at timestamptz not null default now(),
  primary key (phone, category, fact_key)
);
create index if not exists memory_facts_phone_updated_idx
  on public.memory_facts (phone, updated_at desc);

create table if not exists public.telemetry_events (
  id bigint generated always as identity primary key,
  event_type text not null,
  component text not null,
  status text not null default 'info',
  duration_ms integer,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists telemetry_events_created_idx
  on public.telemetry_events (created_at desc);
create index if not exists telemetry_events_component_created_idx
  on public.telemetry_events (component, created_at desc);

create table if not exists public.user_tasks (
  id uuid primary key default gen_random_uuid(),
  phone text not null,
  title text not null,
  status text not null default 'open' check (status in ('open','completed','cancelled')),
  due_at timestamptz,
  follow_up_after timestamptz,
  last_prompted_at timestamptz,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists user_tasks_phone_status_created_idx
  on public.user_tasks (phone, status, created_at);

-- Enable row-level security; access is performed server-side with service_role.
alter table public.conversation_logs enable row level security;
alter table public.banned_users enable row level security;
alter table public.bot_sessions enable row level security;
alter table public.bot_settings enable row level security;
alter table public.user_consent enable row level security;
alter table public.language_progress enable row level security;
alter table public.memory_facts enable row level security;
alter table public.telemetry_events enable row level security;
alter table public.user_tasks enable row level security;

revoke all on table
  public.conversation_logs, public.banned_users, public.bot_sessions, public.bot_settings,
  public.user_consent, public.language_progress, public.memory_facts, public.telemetry_events,
  public.user_tasks
from anon, authenticated;
grant all privileges on table
  public.conversation_logs, public.banned_users, public.bot_sessions, public.bot_settings,
  public.user_consent, public.language_progress, public.memory_facts, public.telemetry_events,
  public.user_tasks
to service_role;
revoke all on all sequences in schema public from anon, authenticated;
grant usage, select on all sequences in schema public to service_role;
