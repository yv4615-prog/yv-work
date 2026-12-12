-- Remove legacy outbound-call reminder fields. Task tracking remains available.
drop index if exists public.user_tasks_due_reminders_idx;

alter table public.user_tasks
  drop column if exists reminder_enabled,
  drop column if exists reminder_sent_at,
  drop column if exists reminder_claimed_at;
