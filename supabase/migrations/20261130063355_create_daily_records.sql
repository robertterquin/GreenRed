create table public.daily_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  entry_date date not null,
  green_note text not null default '',
  red_note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, entry_date),
  constraint daily_records_note_length check (
    char_length(green_note) <= 1200
    and char_length(red_note) <= 1200
  )
);

alter table public.daily_records enable row level security;

revoke all on table public.daily_records from anon, authenticated;
grant select, insert, update, delete on table public.daily_records to authenticated;

create policy "Users read their own daily records"
on public.daily_records for select
to authenticated
using ((select auth.uid()) = user_id);

create policy "Users create their own daily records"
on public.daily_records for insert
to authenticated
with check ((select auth.uid()) = user_id);

create policy "Users update their own daily records"
on public.daily_records for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy "Users delete their own daily records"
on public.daily_records for delete
to authenticated
using ((select auth.uid()) = user_id);
