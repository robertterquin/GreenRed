-- Keep user isolation mandatory even if another permissive policy is added later.
alter table public.daily_records enable row level security;
alter table public.daily_records force row level security;
alter table public.encrypted_daily_records enable row level security;
alter table public.encrypted_daily_records force row level security;
alter table public.user_crypto_profiles enable row level security;
alter table public.user_crypto_profiles force row level security;

revoke all on table public.daily_records, public.encrypted_daily_records,
  public.user_crypto_profiles from public, anon, authenticated;
grant select, delete on table public.daily_records to authenticated;
grant select, insert, update, delete on table public.encrypted_daily_records to authenticated;
grant select, insert on table public.user_crypto_profiles to authenticated;

drop policy if exists "Require record ownership" on public.daily_records;
create policy "Require record ownership" on public.daily_records
as restrictive for all to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Require record ownership" on public.encrypted_daily_records;
create policy "Require record ownership" on public.encrypted_daily_records
as restrictive for all to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Require record ownership" on public.user_crypto_profiles;
create policy "Require record ownership" on public.user_crypto_profiles
as restrictive for all to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

-- This RPC must always use the caller's permissions and fully qualified tables.
alter function public.migrate_legacy_daily_records(jsonb) security invoker;
alter function public.migrate_legacy_daily_records(jsonb) set search_path = '';
revoke all on function public.migrate_legacy_daily_records(jsonb) from public, anon, authenticated;
grant execute on function public.migrate_legacy_daily_records(jsonb) to authenticated;

-- Dashboard-created event-trigger helpers are administrative, never app RPCs.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end;
$$;

-- New public objects need explicit client grants in their own migration.
alter default privileges for role postgres in schema public
  revoke all on tables from public, anon, authenticated;
-- PostgreSQL's built-in PUBLIC execute grant must be revoked globally.
alter default privileges for role postgres
  revoke execute on functions from public;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;
