begin;

-- 実働は終了した集中だけを秒で足す。未計測の行動は母数にだけ加える。
create function public.fm_task_time_actuals(p_task_id uuid default null, p_kind text default null)
returns table (
  scope text, task_id uuid, node_id uuid, task_kind text, phase_key text,
  actual_seconds bigint, session_count bigint, timed_action_count bigint, total_action_count bigint,
  timed_completed_action_count bigint, completed_action_count bigint
)
language sql stable security invoker set search_path = '' as $$
  with recursive tasks as (
    select t.id, t.kind from public.fm_tasks t
      where t.user_id = (select auth.uid()) and (p_task_id is null or t.id = p_task_id)
  ), active_nodes as (
    select n.task_id, n.id, n.is_action, n.done_at, n.phase_key, '{}'::uuid[] as goal_ids
      from public.fm_task_nodes n join tasks t on t.id = n.task_id
      where n.archived_at is null and n.parent_id is null
    union all
    select n.task_id, n.id, n.is_action, n.done_at, coalesce(n.phase_key, p.phase_key), p.goal_ids || p.id
      from active_nodes p join public.fm_task_nodes n on n.parent_id = p.id and n.task_id = p.task_id
      where n.archived_at is null
  ), measured as (
    select f.task_id, f.node_id as action_id, f.task_kind, f.phase_key, f.goal_ids,
      n.done_at is not null as done,
      greatest(0, floor(extract(epoch from (f.ended_at - f.started_at)))::int - coalesce(f.paused_seconds, 0)) as seconds
    from public.fm_focus_sessions f join tasks t on t.id = f.task_id
      left join public.fm_task_nodes n on n.task_id = t.id and n.id = f.node_id
      where f.ended_at is not null and f.user_id = (select auth.uid())
  ), work as (
    select * from measured
    union all
    select n.task_id, n.id, t.kind, n.phase_key, n.goal_ids, n.done_at is not null, null::int
      from active_nodes n join tasks t on t.id = n.task_id
      where n.is_action and not exists (select from measured m where m.action_id = n.id)
  )
  select d.scope, d.task_id, d.node_id, d.task_kind, d.phase_key,
    coalesce(sum(w.seconds), 0), count(w.seconds),
    count(distinct w.action_id) filter (where w.seconds is not null), count(distinct w.action_id),
    count(distinct w.action_id) filter (where w.done and w.seconds is not null),
    count(distinct w.action_id) filter (where w.done)
  from work w cross join lateral (
    select 'task' as scope, w.task_id, null::uuid as node_id, null::text as task_kind, null::text as phase_key
    union all select 'action', w.task_id, w.action_id, null, null where w.action_id is not null
    union all select 'goal', w.task_id, unnest(w.goal_ids), null, null
    union all select 'kind', null, null, w.task_kind, null
    union all select 'phase', null, null, w.task_kind, w.phase_key where w.phase_key is not null
  ) d
  where p_kind is null or w.task_kind = p_kind
  group by d.scope, d.task_id, d.node_id, d.task_kind, d.phase_key;
$$;

revoke all on function public.fm_task_time_actuals(uuid, text) from public, anon;
grant execute on function public.fm_task_time_actuals(uuid, text) to authenticated;

commit;
