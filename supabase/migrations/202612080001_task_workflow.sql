-- Persist the in-progress task confirmation/follow-up flow across calls.
alter table public.bot_sessions
  add column if not exists pending_task_flow jsonb;
