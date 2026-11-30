begin;
select plan(14);

insert into auth.users (id, email)
values
  ('11111111-1111-1111-1111-111111111111', 'owner@example.com'),
  ('22222222-2222-2222-2222-222222222222', 'other@example.com');

set local role anon;
select throws_ok($$select * from public.daily_records$$, '42501', null, 'anon cannot read records');
select throws_ok(
  $$insert into public.daily_records (user_id, entry_date) values ('11111111-1111-1111-1111-111111111111', '2026-11-30')$$,
  '42501', null, 'anon cannot create records'
);
select throws_ok($$update public.daily_records set green_note = 'nope'$$, '42501', null, 'anon cannot update records');
select throws_ok($$delete from public.daily_records$$, '42501', null, 'anon cannot delete records');

set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
select results_eq(
  $$insert into public.daily_records (user_id, entry_date, green_note, red_note)
    values ('11111111-1111-1111-1111-111111111111', '2026-11-30', 'Sent the proposal.', 'Felt rushed.')
    returning green_note$$,
  array['Sent the proposal.'], 'the owner creates a record'
);
select results_eq(
  $$select red_note from public.daily_records where entry_date = '2026-11-30'$$,
  array['Felt rushed.'], 'the owner reads their record'
);
select results_eq(
  $$update public.daily_records set green_note = 'Sent it before lunch.' where entry_date = '2026-11-30' returning green_note$$,
  array['Sent it before lunch.'], 'the owner updates their record'
);

set local request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
select throws_ok(
  $$insert into public.daily_records (user_id, entry_date) values ('11111111-1111-1111-1111-111111111111', '2026-12-01')$$,
  '42501', null, 'another user cannot create a record for the owner'
);
select is_empty($$select * from public.daily_records$$, 'another user reads no records');
select is_empty($$update public.daily_records set red_note = 'stolen' returning red_note$$, 'another user updates no records');

set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
select results_eq(
  $$select green_note from public.daily_records where entry_date = '2026-11-30'$$,
  array['Sent it before lunch.'], 'the denied update left the owner record intact'
);

set local request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
select is_empty($$delete from public.daily_records returning green_note$$, 'another user deletes no records');

set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
select results_eq(
  $$select green_note from public.daily_records where entry_date = '2026-11-30'$$,
  array['Sent it before lunch.'], 'the denied delete left the owner record intact'
);
select results_eq(
  $$delete from public.daily_records where entry_date = '2026-11-30' returning green_note$$,
  array['Sent it before lunch.'], 'the owner deletes their record'
);

select * from finish();
rollback;
