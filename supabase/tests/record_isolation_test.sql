begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select is(
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname in ('daily_records', 'encrypted_daily_records', 'user_crypto_profiles')
   and c.relrowsecurity and c.relforcerowsecurity),
  3::bigint, 'all journal tables enable and force RLS'
);
select is(
  (select count(*) from pg_policies where schemaname = 'public' and policyname = 'Require record ownership' and permissive = 'RESTRICTIVE'),
  3::bigint, 'ownership is an additional restrictive boundary on every journal table'
);
select ok(not has_table_privilege('anon', 'public.daily_records', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'), 'anon has no legacy-record privileges');
select ok(not has_table_privilege('anon', 'public.encrypted_daily_records', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'), 'anon has no encrypted-record privileges');
select ok(not has_table_privilege('anon', 'public.user_crypto_profiles', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'), 'anon has no crypto-profile privileges');
select ok(not has_function_privilege('anon', 'public.migrate_legacy_daily_records(jsonb)', 'EXECUTE'), 'anon cannot execute the migration RPC');
select ok(not has_table_privilege('authenticated', 'public.user_crypto_profiles', 'UPDATE,DELETE,TRUNCATE'), 'clients cannot replace or remove saved crypto profiles');
select ok(not has_table_privilege('authenticated', 'public.daily_records', 'INSERT,UPDATE,TRUNCATE'), 'clients cannot write new plaintext notes');
select ok(not has_table_privilege('authenticated', 'public.encrypted_daily_records', 'TRUNCATE,REFERENCES,TRIGGER'), 'clients have no elevated encrypted-table privileges');
select ok(not (select prosecdef from pg_proc where oid = 'public.migrate_legacy_daily_records(jsonb)'::regprocedure), 'the migration RPC is security invoker');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid = 'public.migrate_legacy_daily_records(jsonb)'::regprocedure), 'the migration RPC uses an empty search path');
select ok(case when to_regprocedure('public.rls_auto_enable()') is null then true else
  not has_function_privilege('anon', 'public.rls_auto_enable()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.rls_auto_enable()', 'EXECUTE') end,
  'the optional administrative RLS helper is not a client RPC');

-- These test objects and their grants disappear with the transaction rollback.
create table public.greenred_rls_qa_table (id integer);
create function public.greenred_rls_qa_function() returns integer language sql as 'select 1';
select ok(not has_table_privilege('anon', 'public.greenred_rls_qa_table', 'SELECT,INSERT,UPDATE,DELETE'), 'new tables are not exposed to anon by default');
select ok(not has_table_privilege('authenticated', 'public.greenred_rls_qa_table', 'SELECT,INSERT,UPDATE,DELETE'), 'new tables require an explicit authenticated grant');
select ok(not has_function_privilege('anon', 'public.greenred_rls_qa_function()', 'EXECUTE'), 'new functions are not exposed to anon by default');
select ok(not has_function_privilege('authenticated', 'public.greenred_rls_qa_function()', 'EXECUTE'), 'new functions require an explicit authenticated grant');

insert into auth.users (id, email) values
  ('55555555-5555-4555-8555-555555555555', 'greenred-rls-owner@example.invalid'),
  ('66666666-6666-4666-8666-666666666666', 'greenred-rls-other@example.invalid');
insert into public.daily_records (id, user_id, entry_date, green_note) values
  ('77777777-7777-4777-8777-777777777777', '55555555-5555-4555-8555-555555555555', '2026-12-01', 'Synthetic legacy note.');

set local role anon;
select throws_ok($$select * from public.encrypted_daily_records$$, '42501', null, 'a signed-out request cannot read encrypted rows');
select throws_ok($$select * from public.user_crypto_profiles$$, '42501', null, 'a signed-out request cannot read crypto profiles');
select throws_ok($$select public.migrate_legacy_daily_records('[]'::jsonb)$$, '42501', null, 'a signed-out request cannot invoke migration');

set local role authenticated;
set local request.jwt.claim.sub = '55555555-5555-4555-8555-555555555555';
select lives_ok($$insert into public.user_crypto_profiles (user_id, crypto_version, verification_ciphertext, verification_iv)
  values ('55555555-5555-4555-8555-555555555555', 2, 'synthetic-verifier', 'synthetic-iv')$$,
  'an owner can create their own crypto profile');
select lives_ok($$insert into public.encrypted_daily_records (id, user_id, ciphertext, iv)
  values ('88888888-8888-4888-8888-888888888888', '55555555-5555-4555-8555-555555555555', 'synthetic-owner-ciphertext', 'synthetic-iv')$$,
  'an owner can save their own encrypted row');
select results_eq($$select ciphertext from public.encrypted_daily_records where id = '88888888-8888-4888-8888-888888888888'$$, array['synthetic-owner-ciphertext'], 'an owner can read their own saved row');
select results_eq($$update public.encrypted_daily_records set ciphertext = 'synthetic-updated' where id = '88888888-8888-4888-8888-888888888888' returning ciphertext$$,
  array['synthetic-updated'], 'an owner can update their own row');
select lives_ok($$insert into public.encrypted_daily_records (id, user_id, crypto_version, ciphertext, iv, updated_at)
  values ('88888888-8888-4888-8888-888888888888', '55555555-5555-4555-8555-555555555555', 1, 'synthetic-updated', 'synthetic-iv', now())
  on conflict (id) do update set id = excluded.id, user_id = excluded.user_id,
    crypto_version = excluded.crypto_version, ciphertext = excluded.ciphertext, iv = excluded.iv, updated_at = excluded.updated_at$$,
  'the app’s owner upsert remains allowed');
select throws_ok($$update public.encrypted_daily_records set user_id = '66666666-6666-4666-8666-666666666666'
  where id = '88888888-8888-4888-8888-888888888888'$$, '42501', null, 'an owner cannot reassign a row to another account');
select throws_ok($$update public.user_crypto_profiles set verification_ciphertext = 'replaced' where user_id = '55555555-5555-4555-8555-555555555555'$$, '42501', null, 'an owner cannot overwrite a remembered-key verifier');

set local request.jwt.claim.sub = '66666666-6666-4666-8666-666666666666';
-- User-editable metadata must not be used as an ownership claim.
set local request.jwt.claims = '{"sub":"66666666-6666-4666-8666-666666666666","role":"authenticated","user_metadata":{"user_id":"55555555-5555-4555-8555-555555555555","role":"admin"}}';
select is_empty($$select id from public.encrypted_daily_records where user_id = '55555555-5555-4555-8555-555555555555'$$, 'another account sees no owner rows even with forged user metadata');
select is_empty($$select user_id from public.user_crypto_profiles where user_id = '55555555-5555-4555-8555-555555555555'$$, 'another account sees no owner crypto profile');
select is_empty($$select id from public.daily_records where user_id = '55555555-5555-4555-8555-555555555555'$$, 'another account sees no owner plaintext legacy note');
select is_empty($$update public.encrypted_daily_records set ciphertext = 'stolen' where id = '88888888-8888-4888-8888-888888888888' returning id$$, 'knowing a record ID does not allow a cross-user update');
select is_empty($$delete from public.encrypted_daily_records where id = '88888888-8888-4888-8888-888888888888' returning id$$, 'knowing a record ID does not allow a cross-user delete');
select throws_ok($$insert into public.encrypted_daily_records (user_id, ciphertext, iv)
  values ('55555555-5555-4555-8555-555555555555', 'stolen', 'iv')$$, '42501', null, 'another account cannot insert for the owner');
select throws_ok($$insert into public.encrypted_daily_records (id, user_id, ciphertext, iv)
  values ('88888888-8888-4888-8888-888888888888', '66666666-6666-4666-8666-666666666666', 'stolen', 'iv')
  on conflict (id) do update set ciphertext = excluded.ciphertext$$, '42501', null, 'upsert cannot overwrite a different owner’s known record ID');
select throws_ok($$insert into public.user_crypto_profiles (user_id, verification_ciphertext, verification_iv)
  values ('55555555-5555-4555-8555-555555555555', 'stolen', 'iv')$$, '42501', null, 'another account cannot create a profile for the owner');
select lives_ok($$insert into public.encrypted_daily_records (user_id, ciphertext, iv)
  values ('66666666-6666-4666-8666-666666666666', 'synthetic-other-ciphertext', 'iv')$$, 'the second account can still save its own row');
select results_eq($$select ciphertext from public.encrypted_daily_records where user_id in ('55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666')$$, array['synthetic-other-ciphertext'], 'a query across both test accounts returns only the caller’s row');

set local request.jwt.claim.sub = '';
set local request.jwt.claims = '{}';
select is_empty($$select id from public.encrypted_daily_records where user_id in ('55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666')$$, 'an authenticated role without a user identity reads no rows');
select is_empty($$select user_id from public.user_crypto_profiles where user_id = '55555555-5555-4555-8555-555555555555'$$, 'a missing user identity reveals no crypto profiles');
select throws_ok($$insert into public.encrypted_daily_records (user_id, ciphertext, iv)
  values ('55555555-5555-4555-8555-555555555555', 'stolen', 'iv')$$, '42501', null, 'a missing user identity cannot insert another account’s data');

reset role;
-- Simulate a future policy mistake, scoped to this transaction only.
create policy "QA overly broad policy" on public.encrypted_daily_records for all to authenticated using (true) with check (true);
create policy "QA overly broad policy" on public.daily_records for all to authenticated using (true) with check (true);
create policy "QA overly broad policy" on public.user_crypto_profiles for all to authenticated using (true) with check (true);
set local role authenticated;
set local request.jwt.claim.sub = '66666666-6666-4666-8666-666666666666';
select results_eq($$select ciphertext from public.encrypted_daily_records where user_id in ('55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666')$$, array['synthetic-other-ciphertext'], 'a broad permissive policy cannot bypass the ownership boundary');
select is_empty($$select id from public.daily_records where user_id = '55555555-5555-4555-8555-555555555555'$$, 'the restrictive boundary also protects legacy notes from broad policies');
select is_empty($$select user_id from public.user_crypto_profiles where user_id = '55555555-5555-4555-8555-555555555555'$$, 'the restrictive boundary also protects crypto profiles from broad policies');
select throws_ok($$insert into public.encrypted_daily_records (user_id, ciphertext, iv)
  values ('55555555-5555-4555-8555-555555555555', 'stolen', 'iv')$$, '42501', null, 'a broad permissive policy cannot enable cross-user insertion');
select is_empty($$delete from public.encrypted_daily_records where user_id = '55555555-5555-4555-8555-555555555555' returning id$$, 'a broad permissive policy cannot enable cross-user deletion');

set local request.jwt.claim.sub = '55555555-5555-4555-8555-555555555555';
select lives_ok($$select public.migrate_legacy_daily_records('[{"crypto_version":1,"ciphertext":"synthetic-migrated","iv":"iv","user_id":"66666666-6666-4666-8666-666666666666"}]'::jsonb)$$,
  'legacy migration works under the owner’s RLS context');
select is_empty($$select id from public.daily_records where user_id = '55555555-5555-4555-8555-555555555555'$$, 'migration removes the owner’s legacy plaintext');
select results_eq($$select ciphertext from public.encrypted_daily_records where user_id in ('55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666') order by ciphertext$$,
  array['synthetic-migrated', 'synthetic-updated'], 'migration ignores a forged user_id inside its JSON payload');
select results_eq($$with removed as (delete from public.encrypted_daily_records where user_id in ('55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666') returning ciphertext)
  select ciphertext from removed order by ciphertext$$,
  array['synthetic-migrated', 'synthetic-updated'], 'an owner can still remove and restore their own notes');

select * from finish();
rollback;
