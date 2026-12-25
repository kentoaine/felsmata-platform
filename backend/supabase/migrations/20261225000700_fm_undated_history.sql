begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create or replace view public.fm_action_history with (security_invoker = true) as
  with samples as (
    select r.event_id as id, r.task_id, r.action_id, r.at, r.kind, r.reason, r.place_kind, null::int as active_seconds
    from public.fm_action_reactions r
    union all
    select f.id, f.task_id, coalesce(f.node_id, f.step_id, f.task_id), f.started_at,
      case when f.completed or f.end_reason in ('action_done', 'timer_done') then 'completed' else 'started' end,
      null, f.place_kind, greatest(0, floor(extract(epoch from f.ended_at - f.started_at))::int - coalesce(f.paused_seconds, 0))
    from public.fm_focus_sessions f where f.end_reason is distinct from 'abandoned'
  )
  select s.*,
    case greatest(n.demand_cognitive, n.demand_physical)
      when 3 then 'heavy' when 2 then 'normal' when 1 then 'light' else coalesce(ph.load, t.load)
    end as load, t.due_at is null as undated
  from samples s
  join public.fm_tasks t on t.id = s.task_id
  left join public.fm_task_nodes n on n.id = s.action_id and n.task_id = t.id
  left join public.fm_task_steps st on st.id = s.action_id and st.task_id = t.id
  left join public.fm_task_phases ph on ph.id = st.phase_id
  union all
  select n.id, n.task_id, n.id, n.done_at, 'completed', null, null, null, t.load, true
  from public.fm_task_nodes n join public.fm_tasks t on t.id = n.task_id
  where n.is_action and n.archived_at is null and n.done_at > now() - interval '90 days'
    and t.due_at is null;

commit;
