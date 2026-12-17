-- Cross-instance serialization for stateful requests from the same caller.
-- Enable with DISTRIBUTED_CALLER_LOCKS_ENABLED=true only after this migration is applied.
create table if not exists public.voice_caller_leases (
  phone text primary key,
  owner_token text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create index if not exists voice_caller_leases_expires_idx
  on public.voice_caller_leases (expires_at);

alter table public.voice_caller_leases enable row level security;
revoke all on public.voice_caller_leases from anon, authenticated;
grant all on public.voice_caller_leases to service_role;

create or replace function public.claim_voice_caller_lease(
  p_phone text,
  p_owner_token text,
  p_lease_seconds integer default 120
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claimed boolean := false;
begin
  if p_phone is null or length(trim(p_phone)) < 7
     or p_owner_token is null or length(trim(p_owner_token)) < 8 then
    return false;
  end if;

  insert into public.voice_caller_leases (phone, owner_token, expires_at, updated_at)
  values (trim(p_phone), p_owner_token, now() + make_interval(secs => least(greatest(coalesce(p_lease_seconds, 120), 30), 180)), now())
  on conflict (phone) do update
    set owner_token = excluded.owner_token,
        expires_at = excluded.expires_at,
        updated_at = now()
    where public.voice_caller_leases.expires_at <= now()
  returning true into claimed;

  return coalesce(claimed, false);
end;
$$;

create or replace function public.release_voice_caller_lease(
  p_phone text,
  p_owner_token text
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  released boolean := false;
begin
  delete from public.voice_caller_leases
   where phone = trim(p_phone)
     and owner_token = p_owner_token
  returning true into released;
  return coalesce(released, false);
end;
$$;

revoke all on function public.claim_voice_caller_lease(text, text, integer) from public, anon, authenticated;
revoke all on function public.release_voice_caller_lease(text, text) from public, anon, authenticated;
grant execute on function public.claim_voice_caller_lease(text, text, integer) to service_role;
grant execute on function public.release_voice_caller_lease(text, text) to service_role;
