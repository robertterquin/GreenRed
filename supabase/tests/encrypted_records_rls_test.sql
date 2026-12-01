begin;
select plan(11);

insert into auth.users (id, email)
values
  ('33333333-3333-3333-3333-333333333333', 'owner@example.com'),
  ('44444444-4444-4444-4444-444444444444', 'other@example.com');

-- Seed a legacy row as the database owner, as it would exist before this migration.
insert into public.daily_records (user_id, entry_date, green_note)
values ('33333333-3333-3333-3333-333333333333', '2026-12-01', 'Original note.');

set local role authenticated;
set local request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
select results_eq(
  $$insert into public.user_crypto_profiles (user_id, crypto_version, verification_ciphertext, verification_iv)
    values ('33333333-3333-3333-3333-333333333333', 2, 'profile-ciphertext', 'profile-iv')
    returning verification_ciphertext$$,
  array['profile-ciphertext'], 'the owner creates their encrypted-profile verifier'
);
select results_eq(
  $$insert into public.encrypted_daily_records (user_id, ciphertext, iv)
    values ('33333333-3333-3333-3333-333333333333', 'ciphertext-one', 'iv-one')
    returning ciphertext$$,
  array['ciphertext-one'], 'the owner creates an encrypted record'
);
select results_eq(
  $$select ciphertext from public.encrypted_daily_records$$,
  array['ciphertext-one'], 'the owner reads only ciphertext'
);

set local request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
select is_empty($$select * from public.user_crypto_profiles$$, 'another user cannot read an owner profile');
select throws_ok(
  $$insert into public.encrypted_daily_records (user_id, ciphertext, iv)
    values ('33333333-3333-3333-3333-333333333333', 'stolen', 'iv')$$,
  '42501', null, 'another user cannot create an encrypted record for the owner'
);
select is_empty($$select * from public.encrypted_daily_records$$, 'another user reads no encrypted records');
select is_empty($$update public.encrypted_daily_records set ciphertext = 'stolen' returning ciphertext$$, 'another user updates no encrypted records');
select is_empty($$delete from public.encrypted_daily_records returning ciphertext$$, 'another user deletes no encrypted records');

set local request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
select lives_ok(
  $$select public.migrate_legacy_daily_records('[{"crypto_version":1,"ciphertext":"ciphertext-two","iv":"iv-two"}]'::jsonb)$$,
  'the owner atomically migrates a legacy record'
);
select is_empty($$select * from public.daily_records$$, 'migration removes plaintext legacy records');
select results_eq(
  $$select ciphertext from public.encrypted_daily_records order by ciphertext$$,
  array['ciphertext-one', 'ciphertext-two'], 'migration preserves the encrypted records'
);

select * from finish();
rollback;
