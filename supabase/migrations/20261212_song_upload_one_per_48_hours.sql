create table if not exists public.song_upload_limits (
  phone text primary key,
  last_uploaded_at timestamptz,
  last_title text,
  last_file_name text,
  pending_token text,
  pending_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.song_upload_limits enable row level security;
revoke all on public.song_upload_limits from anon, authenticated;
grant all on public.song_upload_limits to service_role;

create or replace function public.claim_song_upload(p_phone text, p_request_token text)
returns table(allowed boolean, retry_at timestamptz, reason text)
language plpgsql
security definer
set search_path = public
as $$
declare
  current_row public.song_upload_limits%rowtype;
begin
  if nullif(trim(p_phone), '') is null or nullif(trim(p_request_token), '') is null then
    return query select false, null::timestamptz, 'invalid_request'::text;
    return;
  end if;

  insert into public.song_upload_limits(phone) values (p_phone)
  on conflict (phone) do nothing;

  select * into current_row
  from public.song_upload_limits
  where phone = p_phone
  for update;

  if current_row.last_uploaded_at is not null
     and current_row.last_uploaded_at > now() - interval '48 hours' then
    return query select false, current_row.last_uploaded_at + interval '48 hours', 'cooldown'::text;
    return;
  end if;

  if current_row.pending_until is not null and current_row.pending_until > now() then
    return query select false, current_row.pending_until, 'upload_in_progress'::text;
    return;
  end if;

  update public.song_upload_limits
  set pending_token = p_request_token,
      pending_until = now() + interval '15 minutes',
      updated_at = now()
  where phone = p_phone;

  return query select true, null::timestamptz, null::text;
end;
$$;

create or replace function public.complete_song_upload(
  p_phone text, p_request_token text, p_title text default null, p_file_name text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  update public.song_upload_limits
  set last_uploaded_at = now(),
      last_title = left(coalesce(p_title, ''), 240),
      last_file_name = left(coalesce(p_file_name, ''), 80),
      pending_token = null,
      pending_until = null,
      updated_at = now()
  where phone = p_phone
    and pending_token = p_request_token
    and pending_until > now();

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

create or replace function public.release_song_upload(p_phone text, p_request_token text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  update public.song_upload_limits
  set pending_token = null, pending_until = null, updated_at = now()
  where phone = p_phone and pending_token = p_request_token;

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.claim_song_upload(text, text) from public, anon, authenticated;
revoke all on function public.complete_song_upload(text, text, text, text) from public, anon, authenticated;
revoke all on function public.release_song_upload(text, text) from public, anon, authenticated;
grant execute on function public.claim_song_upload(text, text) to service_role;
grant execute on function public.complete_song_upload(text, text, text, text) to service_role;
grant execute on function public.release_song_upload(text, text) to service_role;