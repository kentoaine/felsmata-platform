begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- 着いた・離れた・予定が終わったときに出した「いまここでやること」。回数と断られた直後の抑制に使う。
create table public.fm_place_prompts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_date date not null,
  trigger text not null check (trigger in ('arrived', 'left', 'event_ended')),
  place_kind text not null check (place_kind in ('home', 'work', 'away', 'other')),
  place_name text check (
    char_length(place_name) between 1 and 20 and place_name !~ '[0-9]+[.,．][0-9]+|[0-9]+(-[0-9]+)+|丁目|番地'
  ),
  task_id uuid not null references public.fm_tasks (id) on delete cascade,
  node_id uuid,
  reason text not null check (reason in ('agreed_start', 'deadline', 'place_suits_memory', 'place_suits_record', 'open_task')),
  response text check (response in ('accepted', 'declined')),
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  check ((response is null) = (responded_at is null))
);
create index fm_place_prompts_user_created on public.fm_place_prompts (user_id, created_at desc);

alter table public.fm_place_prompts enable row level security;
revoke all on public.fm_place_prompts from anon, authenticated;
grant select, insert, delete on public.fm_place_prompts to authenticated;
grant update (response, responded_at) on public.fm_place_prompts to authenticated;
create policy fm_place_prompts_own on public.fm_place_prompts for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy fm_place_prompts_own_task on public.fm_place_prompts as restrictive for all to authenticated
  using (true)
  with check (exists (select 1 from public.fm_tasks t where t.id = task_id and t.user_id = (select auth.uid())));

commit;
