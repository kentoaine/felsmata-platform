begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- 場所は種類と本人が付けた短い名前だけを持つ。座標や番地に見える名前は入れない。
alter table public.fm_focus_sessions
  add column place_kind text check (place_kind in ('home', 'work', 'away', 'other')),
  add column place_name text check (
    char_length(place_name) between 1 and 20 and place_name !~ '[0-9]+[.,．][0-9]+|[0-9]+(-[0-9]+)+|丁目|番地'
  ),
  add constraint fm_focus_sessions_place_name check (place_name is null or place_kind is not null);

alter table public.fm_placements
  add column place_kind text check (place_kind in ('home', 'work', 'away', 'other')),
  add column place_name text check (
    char_length(place_name) between 1 and 20 and place_name !~ '[0-9]+[.,．][0-9]+|[0-9]+(-[0-9]+)+|丁目|番地'
  ),
  add constraint fm_placements_place_name check (place_name is null or place_kind is not null);

create or replace function public.fm_record_placements(p_plan_date date, p_now timestamptz, p_placements jsonb) returns void
language sql security invoker set search_path = '' as $$
  -- 空の計画を含め、同じ本人・日付の再計画を順に反映する。
  select pg_advisory_xact_lock(hashtext(auth.uid()::text), p_plan_date - date '2000-01-01');

  insert into public.fm_placements (plan_date, task_id, step_id, load, placed_at, place_kind, place_name)
  select p_plan_date, t.id, s.id, p.load, p.placed_at, p.place_kind, p.place_name
  from jsonb_to_recordset(p_placements) as p(
    task_id uuid, step_id uuid, load text, placed_at timestamptz, place_kind text, place_name text
  )
  join public.fm_task_steps s on s.id = p.step_id and s.task_id = p.task_id
  join public.fm_tasks t on t.id = s.task_id
  -- 計画の計算中に完了したタスクやステップを、前の計画から pending に戻さない。
  where s.done_at is null and t.status <> 'done'
  order by t.id, s.id
  for share of t, s
  on conflict (user_id, step_id, plan_date) where step_id is not null do update
    set placed_at = excluded.placed_at, load = excluded.load, outcome = 'pending',
        place_kind = excluded.place_kind, place_name = excluded.place_name
    where fm_placements.outcome in ('pending', 'dropped');

  update public.fm_placements f set outcome = 'dropped'
  where f.user_id = (select auth.uid()) and f.plan_date = p_plan_date and f.outcome = 'pending'
    and f.placed_at > p_now
    and not exists (
      select 1 from jsonb_to_recordset(p_placements) as p(task_id uuid, step_id uuid)
      where p.step_id = f.step_id and p.task_id = f.task_id
    );
$$;

-- 集中を始めたときの場所。最初に届いた場所を残し、終了の送信で書き換えない。
create function public.fm_set_focus_place(p_session_id uuid, p_place_kind text, p_place_name text) returns void
language sql security invoker set search_path = '' as $$
  update public.fm_focus_sessions set place_kind = p_place_kind, place_name = p_place_name
  where id = p_session_id and user_id = (select auth.uid()) and place_kind is null;
$$;
revoke all on function public.fm_set_focus_place(uuid, text, text) from public, anon;
grant execute on function public.fm_set_focus_place(uuid, text, text) to authenticated;

commit;
