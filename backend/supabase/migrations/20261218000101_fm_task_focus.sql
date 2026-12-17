begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- step_id は旧版の再分解で null になる。実績のある行動は退避し、タスクごと消す場合だけ参照も消える。
alter table public.fm_focus_sessions
  add column node_id uuid,
  add column goal_ids uuid[],
  add column phase_key text,
  add column task_kind text,
  add column end_reason text check (end_reason in ('completed', 'timer_done', 'action_done', 'stopped', 'abandoned')),
  add check (ended_at is not null or end_reason is null),
  add foreign key (task_id, node_id) references public.fm_task_nodes (task_id, id);
create index fm_focus_sessions_node on public.fm_focus_sessions (task_id, node_id, started_at)
  where node_id is not null;

-- 種類・工程・ゴールの経路は初回の値を固定する。旧版は開始時に一歩を省き、終了時に指定できる。
create function fm_private.snapshot_task_focus() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  current_kind text;
begin
  -- 旧版の completed から時間切れと本人による完了は区別できない。
  if new.ended_at is not null and (new.end_reason is null or (
    tg_op = 'UPDATE' and new.completed <> old.completed and new.end_reason = old.end_reason
      and old.end_reason in ('completed', 'stopped')
  )) then
    new.end_reason := case when new.completed then 'completed' else 'stopped' end;
  end if;
  if tg_op = 'UPDATE' then
    if (new.user_id, new.task_id, new.started_at) is distinct from (old.user_id, old.task_id, old.started_at)
        or (old.node_id is not null and (new.node_id is distinct from old.node_id
            or (new.step_id is not null and new.step_id <> old.node_id))) then
      raise check_violation using message = 'focus session identity cannot change';
    end if;
    new.task_kind := old.task_kind;
    new.phase_key := old.phase_key;
    new.goal_ids := old.goal_ids;
    if old.node_id is not null or (new.node_id is null and new.step_id is null) then return new; end if;
  end if;

  select kind into current_kind from public.fm_tasks
    where id = new.task_id and user_id = new.user_id for no key update;
  if not found then raise insufficient_privilege; end if;
  if tg_op = 'INSERT' then new.task_kind := current_kind; end if;
  new.node_id := coalesce(new.node_id, new.step_id);
  new.phase_key := null;
  new.goal_ids := '{}';
  if new.node_id is not null then
    if new.step_id is not null and new.step_id <> new.node_id then
      raise check_violation using message = 'step and action must match';
    end if;
    with recursive lineage as (
      select id, parent_id, phase_key, 0 as distance from public.fm_task_nodes
        where task_id = new.task_id and user_id = new.user_id and id = new.node_id
          and is_action and archived_at is null
      union all
      select p.id, p.parent_id, p.phase_key, c.distance + 1 from lineage c
        join public.fm_task_nodes p on p.id = c.parent_id and p.task_id = new.task_id
    )
    select (array_agg(phase_key order by distance) filter (where phase_key is not null))[1],
           coalesce(array_agg(id order by distance desc) filter (where distance > 0), '{}')
      into new.phase_key, new.goal_ids from lineage having count(*) > 0;
    if not found then raise insufficient_privilege; end if;
  end if;
  return new;
end $$;

create function fm_private.note_action_start() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  update public.fm_task_nodes set started_at = new.started_at
    where task_id = new.task_id and id = new.node_id and user_id = new.user_id
      and (started_at is null or started_at > new.started_at);
  return null;
end $$;
revoke all on function fm_private.snapshot_task_focus(), fm_private.note_action_start() from public, anon, authenticated;

-- 再分解と同じ順で親をロックする。開始後に一歩が消えても、同じ記録への終了・再送は受け取る。
create or replace function public.fm_upsert_focus_session(
  p_task_id uuid, p_step_id uuid, p_planned_minutes integer, p_started_at timestamptz,
  p_ended_at timestamptz, p_completed boolean, p_paused_seconds integer default null
) returns table(id uuid)
language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.fm_tasks t where t.id = p_task_id for no key update;
  if not found then return; end if;
  if p_step_id is not null and not exists (
    select from public.fm_task_steps s where s.id = p_step_id and s.task_id = p_task_id
  ) then
    if not exists (select from public.fm_focus_sessions f where f.task_id = p_task_id
        and f.started_at = p_started_at and f.node_id = p_step_id) then return; end if;
    p_step_id := null;
  end if;

  return query
    insert into public.fm_focus_sessions as f
      (task_id, step_id, planned_minutes, started_at, ended_at, completed, paused_seconds)
    values (p_task_id, p_step_id, p_planned_minutes, p_started_at, p_ended_at, p_completed, p_paused_seconds)
    on conflict (user_id, started_at) do update set
      step_id = case when f.ended_at is not null and excluded.ended_at is null then f.step_id
                     else coalesce(excluded.step_id, f.step_id) end,
      planned_minutes = case when f.ended_at is not null and excluded.ended_at is null then f.planned_minutes
                             else excluded.planned_minutes end,
      ended_at = coalesce(excluded.ended_at, f.ended_at),
      completed = case when excluded.ended_at is null then f.completed else excluded.completed end,
      paused_seconds = case when f.ended_at is not null and excluded.ended_at is null then f.paused_seconds
                            else coalesce(excluded.paused_seconds, f.paused_seconds) end
      where f.task_id = excluded.task_id
    returning f.id;
end $$;

commit;
