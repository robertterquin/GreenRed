begin;
select plan(13);

insert into auth.users (id, email)
values
  ('11111111-1111-1111-1111-111111111111', 'owner@example.com'),
  ('22222222-2222-2222-2222-222222222222', 'other@example.com');

-- This represents a note written before encrypted storage was introduced.
insert into public.daily_records (user_id, entry_date, green_note, red_note)
values ('11111111-1111-1111-1111-111111111111', '2026-11-30', 'Sent the proposal.', 'Felt rushed.');

set local role anon;
select throws_ok($$select * from public.daily_records$$, '42501', null, 'anon cannot read legacy records');
select throws_ok(
  $$insert into public.daily_records (user_id, entry_date) values ('11111111-1111-1111-1111-111111111111', '2026-12-01')$$,
  '42501', null, 'anon cannot create legacy records'
);
select throws_ok($$update public.daily_records set green_note = 'nope'$$, '42501', null, 'anon cannot update legacy records');
select throws_ok($$delete from public.daily_records$$, '42501', null, 'anon cannot delete legacy records');

set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
select results_eq(
  $$select green_note from public.daily_records where entry_date = '2026-11-30'$$,
  array['Sent the proposal.'], 'the owner can read a legacy record for migration'
);
select throws_ok(
  $$insert into public.daily_records (user_id, entry_date) values ('11111111-1111-1111-1111-111111111111', '2026-12-01')$$,
  '42501', null, 'the owner cannot create new plaintext records'
);
select throws_ok(
  $$update public.daily_records set green_note = 'Sent it before lunch.' where entry_date = '2026-11-30'$$,
  '42501', null, 'the owner cannot update plaintext records'
);
select results_eq(
  $$select green_note from public.daily_records where entry_date = '2026-11-30'$$,
  array['Sent the proposal.'], 'the denied update leaves the legacy record intact'
);

set local request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
select throws_ok(
  $$insert into public.daily_records (user_id, entry_date) values ('11111111-1111-1111-1111-111111111111', '2026-12-01')$$,
  '42501', null, 'another user cannot create a legacy record for the owner'
);
select is_empty($$select * from public.daily_records$$, 'another user reads no legacy records');
select throws_ok($$update public.daily_records set red_note = 'stolen' returning red_note$$, '42501', null, 'another user cannot update legacy records');
select is_empty($$delete from public.daily_records returning green_note$$, 'another user deletes no legacy records');

set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
select results_eq(
  $$delete from public.daily_records where entry_date = '2026-11-30' returning green_note$$,
  array['Sent the proposal.'], 'the owner can delete their legacy record during migration'
);

select * from finish();
rollback;
