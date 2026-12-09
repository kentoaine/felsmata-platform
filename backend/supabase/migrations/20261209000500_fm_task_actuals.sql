alter table public.fm_focus_sessions
  add column paused_seconds integer,
  add check (paused_seconds is null or paused_seconds >= 0),
  add check (paused_seconds is null or ended_at is null
             or paused_seconds <= extract(epoch from (ended_at - started_at)));

create index fm_focus_sessions_user_task on public.fm_focus_sessions (user_id, task_id);

drop function public.fm_upsert_focus_session(uuid, uuid, integer, timestamptz, timestamptz, boolean);
create function public.fm_upsert_focus_session(
  p_task_id uuid, p_step_id uuid, p_planned_minutes integer, p_started_at timestamptz,
  p_ended_at timestamptz, p_completed boolean, p_paused_seconds integer default null
) returns table(id uuid)
language sql security invoker set search_path = '' as $$
  insert into public.fm_focus_sessions as f
    (task_id, step_id, planned_minutes, started_at, ended_at, completed, paused_seconds)
  select t.id, p_step_id, p_planned_minutes, p_started_at, p_ended_at, p_completed, p_paused_seconds
  from public.fm_tasks t
  where t.id = p_task_id and (p_step_id is null or exists (
    select 1 from public.fm_task_steps s where s.id = p_step_id and s.task_id = t.id
  ))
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
$$;

create function public.fm_task_actuals(p_limit integer default 50)
returns table(task_id uuid, estimated_minutes integer, actual_minutes integer, sessions integer, completed_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select t.id, steps.estimated_minutes, focus.actual_minutes, focus.sessions, t.completed_at
  from public.fm_tasks t
  cross join lateral (
    select sum(s.minutes)::integer as estimated_minutes
    from public.fm_task_steps s
    where s.task_id = t.id and s.user_id = t.user_id
  ) steps
  cross join lateral (
    select round(sum(greatest(0, least(
      extract(epoch from (f.ended_at - f.started_at)) - coalesce(f.paused_seconds, 0),
      f.planned_minutes * 60
    ))) / 60.0)::integer as actual_minutes,
      count(*)::integer as sessions
    from public.fm_focus_sessions f
    where f.user_id = t.user_id and f.task_id = t.id and f.ended_at is not null
  ) focus
  where t.status = 'done' and steps.estimated_minutes > 0 and focus.actual_minutes > 0
  order by t.completed_at desc nulls last, t.id
  limit greatest(1, least(coalesce(p_limit, 50), 200));
$$;

revoke all on function public.fm_upsert_focus_session(uuid, uuid, integer, timestamptz, timestamptz, boolean, integer),
  public.fm_task_actuals(integer) from public, anon;
grant execute on function public.fm_upsert_focus_session(uuid, uuid, integer, timestamptz, timestamptz, boolean, integer),
  public.fm_task_actuals(integer) to authenticated;
