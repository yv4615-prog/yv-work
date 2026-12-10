-- ==========================================
-- הקמת מסד הנתונים. מריצים פעם אחת ב-SQL Editor של Supabase.
-- אפשר להריץ שוב בבטחה: כל הפקודות idempotent.
-- ==========================================

-- 1) שיחות (זיכרון ותיעוד)
create table if not exists conversation_logs (
  id bigint generated always as identity primary key,
  phone text not null,
  question text,
  answer text,
  model text,
  user_name text,
  user_city text,
  created_at timestamptz not null default now()
);
create index if not exists conversation_logs_phone_created_idx on conversation_logs (phone, created_at);

-- 2) חסימות
create table if not exists banned_users (
  phone text primary key,
  reason text,
  created_at timestamptz not null default now()
);

-- 3) סשנים (נשמרים בין הפעלות של השרת)
create table if not exists bot_sessions (
  phone text primary key,
  history jsonb not null default '[]',
  language text not null default 'he',
  persona text,
  user_name text,
  user_city text,
  blocked_attempts int not null default 0,
  updated_at timestamptz not null default now()
);

-- 4) הגדרות חיות של המנהל
create table if not exists bot_settings (
  key text primary key,
  value jsonb,
  updated_at timestamptz not null default now()
);

-- 5) הסכמה לשמירת נתונים. סטטוס: accepted | declined | withdrawn
create table if not exists user_consent (
  phone text primary key,
  status text not null,
  updated_at timestamptz not null default now()
);

-- 6) התקדמות בתרגול אנגלית
create table if not exists language_progress (
  phone text not null,
  language text not null default 'en',
  level text,
  mistakes jsonb not null default '{}',
  sessions int not null default 0,
  lesson_index int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (phone, language)
);
alter table language_progress add column if not exists lesson_index int not null default 0;

-- RLS: המפתח שהשרת משתמש בו (service role) עוקף את RLS,
-- ולכן מפתח anon או publishable לא יכול לקרוא או לכתוב לטבלאות האלה.
alter table conversation_logs enable row level security;
alter table banned_users enable row level security;
alter table bot_sessions enable row level security;
alter table bot_settings enable row level security;
alter table user_consent enable row level security;
alter table language_progress enable row level security;


-- Structured long-term memory: explicit user-provided profile facts only.
create table if not exists memory_facts (
  phone text not null,
  category text not null,
  fact_key text not null,
  content text not null,
  updated_at timestamptz not null default now(),
  primary key (phone, category, fact_key)
);
create index if not exists memory_facts_phone_updated_idx on memory_facts (phone, updated_at desc);
alter table memory_facts enable row level security;

-- Operational telemetry intentionally excludes phone numbers, transcripts and credentials.
create table if not exists telemetry_events (
  id bigint generated always as identity primary key,
  event_type text not null,
  component text not null,
  status text not null default 'info',
  duration_ms integer,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists telemetry_events_created_idx on telemetry_events (created_at desc);
create index if not exists telemetry_events_component_created_idx on telemetry_events (component, created_at desc);
alter table telemetry_events enable row level security;



 
-- 9) משימות אישיות ומעקב יזום. המפתח היחיד לזהות משתמש הוא מספר הטלפון של ימות.
create table if not exists user_tasks (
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
create index if not exists user_tasks_phone_status_created_idx on user_tasks (phone, status, created_at);
alter table user_tasks enable row level security;

-- Numbered Yemot song library and per-caller favorite audio copies.
ALTER TABLE public.bot_sessions ADD COLUMN IF NOT EXISTS last_song jsonb;

CREATE TABLE IF NOT EXISTS public.song_file_counters (
  folder text PRIMARY KEY CHECK (folder ~ '^[0-9]+
-- Public/regular authenticated API roles receive no table access; the server's
-- SUPABASE_SERVICE_ROLE_KEY maps to service_role and bypasses RLS by design.
revoke all on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
from anon, authenticated;

grant all privileges on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
to service_role;

-- Identity/serial sequence access used by inserts into identity-backed tables.
revoke all on all sequences in schema public from anon, authenticated;
grant usage, select on all sequences in schema public to service_role;

),
  next_number bigint NOT NULL DEFAULT 0 CHECK (next_number >= 0)
);
ALTER TABLE public.song_file_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.song_file_counters FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.song_file_counters TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_song_file_number(p_folder text, p_min_next bigint DEFAULT 0)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $
DECLARE
  reserved_number bigint;
BEGIN
  IF p_folder IS NULL OR p_folder !~ '^[0-9]+
-- Public/regular authenticated API roles receive no table access; the server's
-- SUPABASE_SERVICE_ROLE_KEY maps to service_role and bypasses RLS by design.
revoke all on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
from anon, authenticated;

grant all privileges on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
to service_role;

-- Identity/serial sequence access used by inserts into identity-backed tables.
revoke all on all sequences in schema public from anon, authenticated;
grant usage, select on all sequences in schema public to service_role;

 THEN
    RAISE EXCEPTION 'Invalid song folder';
  END IF;
  INSERT INTO public.song_file_counters(folder, next_number)
  VALUES (p_folder, GREATEST(COALESCE(p_min_next, 0), 0) + 1)
  ON CONFLICT (folder) DO UPDATE
    SET next_number = GREATEST(public.song_file_counters.next_number,
                               GREATEST(COALESCE(p_min_next, 0), 0)) + 1
  RETURNING next_number - 1 INTO reserved_number;
  RETURN reserved_number;
END;
$;
REVOKE ALL ON FUNCTION public.reserve_song_file_number(text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_song_file_number(text, bigint) TO service_role;

CREATE TABLE IF NOT EXISTS public.song_favorites (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  phone text NOT NULL,
  youtube_video_id text NOT NULL CHECK (youtube_video_id ~ '^[A-Za-z0-9_-]{11}
-- Public/regular authenticated API roles receive no table access; the server's
-- SUPABASE_SERVICE_ROLE_KEY maps to service_role and bypasses RLS by design.
revoke all on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
from anon, authenticated;

grant all privileges on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
to service_role;

-- Identity/serial sequence access used by inserts into identity-backed tables.
revoke all on all sequences in schema public from anon, authenticated;
grant usage, select on all sequences in schema public to service_role;

),
  title text NOT NULL,
  file_name text NOT NULL,
  yemot_folder text NOT NULL DEFAULT '8',
  source_file_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT song_favorites_phone_video_unique UNIQUE (phone, youtube_video_id)
);
ALTER TABLE public.song_favorites ADD COLUMN IF NOT EXISTS source_file_name text;
ALTER TABLE public.song_favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.song_favorites DROP CONSTRAINT IF EXISTS song_favorites_folder_file_unique;
ALTER TABLE public.song_favorites DROP CONSTRAINT IF EXISTS song_favorites_file_name_check;
ALTER TABLE public.song_favorites
  ADD CONSTRAINT song_favorites_file_name_check CHECK (file_name ~ '^[0-9]{3,}[.]wav
-- Public/regular authenticated API roles receive no table access; the server's
-- SUPABASE_SERVICE_ROLE_KEY maps to service_role and bypasses RLS by design.
revoke all on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
from anon, authenticated;

grant all privileges on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
to service_role;

-- Identity/serial sequence access used by inserts into identity-backed tables.
revoke all on all sequences in schema public from anon, authenticated;
grant usage, select on all sequences in schema public to service_role;

);
REVOKE ALL ON TABLE public.song_favorites FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.song_favorites TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

ALTER TABLE public.song_library DROP CONSTRAINT IF EXISTS song_library_folder_title_unique;
CREATE UNIQUE INDEX IF NOT EXISTS song_library_folder_video_unique
  ON public.song_library (yemot_folder, youtube_video_id);
CREATE UNIQUE INDEX IF NOT EXISTS song_library_folder_file_unique
  ON public.song_library (yemot_folder, yemot_file_name);

-- Explicit least-privilege API grants.
-- Public/regular authenticated API roles receive no table access; the server's
-- SUPABASE_SERVICE_ROLE_KEY maps to service_role and bypasses RLS by design.
revoke all on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
from anon, authenticated;

grant all privileges on table
  public.conversation_logs,
  public.banned_users,
  public.bot_sessions,
  public.bot_settings,
  public.user_consent,
  public.language_progress,
  public.memory_facts,
  public.telemetry_events,
  public.user_tasks
to service_role;

-- Identity/serial sequence access used by inserts into identity-backed tables.
revoke all on all sequences in schema public from anon, authenticated;
grant usage, select on all sequences in schema public to service_role;

