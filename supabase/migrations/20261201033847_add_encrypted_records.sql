create table public.user_crypto_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  crypto_version smallint not null default 1 check (crypto_version = 1),
  verification_ciphertext text not null,
  verification_iv text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.encrypted_daily_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  crypto_version smallint not null default 1 check (crypto_version = 1),
  ciphertext text not null,
  iv text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index encrypted_daily_records_user_id_idx on public.encrypted_daily_records (user_id);

alter table public.user_crypto_profiles enable row level security;
alter table public.encrypted_daily_records enable row level security;

revoke all on table public.user_crypto_profiles from anon, authenticated;
revoke all on table public.encrypted_daily_records from anon, authenticated;
grant select, insert on table public.user_crypto_profiles to authenticated;
grant select, insert, update, delete on table public.encrypted_daily_records to authenticated;

-- Leave old notes readable only long enough for their owner to encrypt them.
-- New plaintext records must never be created after this rollout.
revoke insert, update on table public.daily_records from authenticated;

create policy "Users read their own crypto profile"
on public.user_crypto_profiles for select
to authenticated
using ((select auth.uid()) = user_id);

create policy "Users create their own crypto profile"
on public.user_crypto_profiles for insert
to authenticated
with check ((select auth.uid()) = user_id);

create policy "Users read their own encrypted records"
on public.encrypted_daily_records for select
to authenticated
using ((select auth.uid()) = user_id);

create policy "Users create their own encrypted records"
on public.encrypted_daily_records for insert
to authenticated
with check ((select auth.uid()) = user_id);

create policy "Users update their own encrypted records"
on public.encrypted_daily_records for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy "Users delete their own encrypted records"
on public.encrypted_daily_records for delete
to authenticated
using ((select auth.uid()) = user_id);

create function public.migrate_legacy_daily_records(rows jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if jsonb_typeof(rows) <> 'array' then
    raise exception 'Encrypted rows must be an array';
  end if;

  insert into public.encrypted_daily_records (user_id, crypto_version, ciphertext, iv)
  select (select auth.uid()), item.crypto_version, item.ciphertext, item.iv
  from jsonb_to_recordset(rows) as item(crypto_version smallint, ciphertext text, iv text);

  delete from public.daily_records where user_id = (select auth.uid());
end;
$$;

revoke all on function public.migrate_legacy_daily_records(jsonb) from public;
grant execute on function public.migrate_legacy_daily_records(jsonb) to authenticated;
