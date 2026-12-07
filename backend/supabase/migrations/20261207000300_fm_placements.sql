alter table public.fm_focus_sessions
  add unique (user_id, started_at),
  add check (not completed or ended_at is not null),
  add check (ended_at between started_at and started_at + interval '4 hours');

-- 古い集中記録を再分解で更新する場合にも備え、開始時刻の受付期限は入力時だけ確認する。
create function public.fm_check_focus_start() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.started_at is distinct from old.started_at then
    if new.started_at not between now() - interval '24 hours' and now() + interval '5 minutes' then
      raise check_violation using message = 'focus start outside accepted window';
    end if;
  end if;
  return new;
end
$$;
create trigger fm_check_focus_start before insert or update of started_at on public.fm_focus_sessions
  for each row execute function public.fm_check_focus_start();

create function public.fm_upsert_focus_session(
  p_task_id uuid, p_step_id uuid, p_planned_minutes integer, p_started_at timestamptz,
  p_ended_at timestamptz, p_completed boolean
) returns table(id uuid)
language sql security invoker set search_path = '' as $$
  insert into public.fm_focus_sessions as f (task_id, step_id, planned_minutes, started_at, ended_at, completed)
  select t.id, p_step_id, p_planned_minutes, p_started_at, p_ended_at, p_completed
  from public.fm_tasks t
  where t.id = p_task_id and (p_step_id is null or exists (
    select 1 from public.fm_task_steps s where s.id = p_step_id and s.task_id = t.id
  ))
  on conflict (user_id, started_at) do update set
    -- 終了の後に開始が再送されても、終了時のステップ・時間・完了状態を保つ。
    step_id = case when f.ended_at is not null and excluded.ended_at is null then f.step_id
                   else coalesce(excluded.step_id, f.step_id) end,
    planned_minutes = case when f.ended_at is not null and excluded.ended_at is null then f.planned_minutes else excluded.planned_minutes end,
    ended_at = coalesce(excluded.ended_at, f.ended_at),
    completed = case when excluded.ended_at is null then f.completed else excluded.completed end
    where f.task_id = excluded.task_id
  returning f.id;
$$;

-- 集中ブロックをいつ置いたか、その時の負荷、やったか、いつやったかを記録する。
-- これらは行動の記録であり、健康の実測値は含まない。
create table public.fm_placements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_date date not null,
  task_id uuid not null references public.fm_tasks (id) on delete cascade,
  step_id uuid references public.fm_task_steps (id) on delete set null,
  load text not null check (load in ('light', 'normal', 'heavy')),
  placed_at timestamptz not null,
  -- missed は計画日を過ぎた未実行の配置、dropped は開始前の再計画やタスクの完了・再分解で取り下げた配置。
  outcome text not null default 'pending' check (outcome in ('pending', 'done', 'missed', 'dropped')),
  done_at timestamptz,
  created_at timestamptz not null default now(),
  check ((outcome = 'done') = (done_at is not null))
);
create unique index fm_placements_step_date on public.fm_placements (user_id, step_id, plan_date)
  where step_id is not null;
create index fm_placements_user_date on public.fm_placements (user_id, plan_date desc);

do $$
declare
  t text;
begin
  foreach t in array array['fm_placements'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
      t || '_own', t
    );
  end loop;
end
$$;

-- 外部キーだけでは、別の利用者のステップや親の異なるタスクを参照できてしまう。
create policy fm_placements_own_step on public.fm_placements as restrictive for all to authenticated
  using (true) with check (
    exists (select 1 from public.fm_tasks t where t.id = fm_placements.task_id)
    and (step_id is null or exists (
      select 1 from public.fm_task_steps s where s.id = fm_placements.step_id and s.task_id = fm_placements.task_id
    ))
  );

-- 再分解でステップが消えたら、その日の再計画がなくても未実行として数えない。
create function public.fm_drop_detached_placement() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.outcome := 'dropped';
  return new;
end
$$;
create trigger fm_drop_detached_placement before update of step_id on public.fm_placements
  for each row when (old.step_id is not null and new.step_id is null and new.outcome = 'pending')
  execute function public.fm_drop_detached_placement();

create function public.fm_record_placements(p_plan_date date, p_now timestamptz, p_placements jsonb) returns void
language sql security invoker set search_path = '' as $$
  -- 空の計画を含め、同じ本人・日付の再計画を順に反映する。
  select pg_advisory_xact_lock(hashtext(auth.uid()::text), p_plan_date - date '2000-01-01');

  insert into public.fm_placements (plan_date, task_id, step_id, load, placed_at)
  select p_plan_date, t.id, s.id, p.load, p.placed_at
  from jsonb_to_recordset(p_placements) as p(task_id uuid, step_id uuid, load text, placed_at timestamptz)
  join public.fm_task_steps s on s.id = p.step_id and s.task_id = p.task_id
  join public.fm_tasks t on t.id = s.task_id
  -- 計画の計算中に完了したタスクやステップを、前の計画から pending に戻さない。
  where s.done_at is null and t.status <> 'done'
  order by t.id, s.id
  for share of t, s
  on conflict (user_id, step_id, plan_date) where step_id is not null do update
    set placed_at = excluded.placed_at, load = excluded.load, outcome = 'pending'
    where fm_placements.outcome in ('pending', 'dropped');

  update public.fm_placements f set outcome = 'dropped'
  where f.user_id = (select auth.uid()) and f.plan_date = p_plan_date and f.outcome = 'pending'
    and f.placed_at > p_now
    and not exists (
      select 1 from jsonb_to_recordset(p_placements) as p(task_id uuid, step_id uuid)
      where p.step_id = f.step_id and p.task_id = f.task_id
    );
$$;

-- タスクを直接完了にしたときは、同時に指定された編集と pending の取り下げをまとめて保存する。
create function public.fm_complete_task(p_task_id uuid, p_patch jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  update public.fm_tasks t set
    status = 'done',
    completed_at = coalesce(t.completed_at, now()),
    title = coalesce(p_patch->>'title', t.title),
    goal = coalesce(p_patch->>'goal', t.goal),
    load = coalesce(p_patch->>'load', t.load),
    category_id = case when p_patch ? 'category_id' then (p_patch->>'category_id')::uuid else t.category_id end,
    due_at = case when p_patch ? 'due_at' then (p_patch->>'due_at')::timestamptz else t.due_at end
  where t.id = p_task_id;
  if found then
    update public.fm_placements set outcome = 'dropped'
    where user_id = (select auth.uid()) and task_id = p_task_id and outcome = 'pending';
  end if;
end
$$;

create function public.fm_set_step_done(p_step_id uuid, p_done_at timestamptz, p_plan_date date)
returns setof public.fm_task_steps
language plpgsql security invoker set search_path = '' as $$
declare
  step public.fm_task_steps%rowtype;
begin
  select * into step from public.fm_task_steps where id = p_step_id for update;
  if not found then return; end if;

  -- 同じ完了通知の再送で完了時刻を更新しない。
  if step.done_at is null or p_done_at is null then
    update public.fm_task_steps set done_at = p_done_at where id = p_step_id returning * into step;
    if p_done_at is null then
      update public.fm_placements set outcome = 'pending', done_at = null
      where step_id = p_step_id and plan_date = p_plan_date and outcome = 'done';
    else
      update public.fm_placements set outcome = 'done', done_at = p_done_at
      where step_id = p_step_id and plan_date = p_plan_date and outcome = 'pending';
    end if;
  end if;
  return next step;
end
$$;

revoke all on function public.fm_check_focus_start(), public.fm_drop_detached_placement() from public, anon, authenticated;
revoke all on function public.fm_upsert_focus_session(uuid, uuid, integer, timestamptz, timestamptz, boolean),
  public.fm_record_placements(date, timestamptz, jsonb), public.fm_complete_task(uuid, jsonb), public.fm_set_step_done(uuid, timestamptz, date)
  from public, anon;
grant execute on function public.fm_upsert_focus_session(uuid, uuid, integer, timestamptz, timestamptz, boolean),
  public.fm_record_placements(date, timestamptz, jsonb), public.fm_complete_task(uuid, jsonb), public.fm_set_step_done(uuid, timestamptz, date)
  to authenticated;
