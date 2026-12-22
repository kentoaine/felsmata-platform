begin;

-- 本人が一つずつ終えた行動の、見積もりと集中の合計。放置で閉じた記録・1分未満の記録・本人が指定した分数は含めない。
create function public.fm_action_actuals()
returns table (task_kind text, estimated_minutes integer, actual_seconds bigint)
language sql stable security invoker set search_path = '' as $$
  with measured as (
    select f.node_id,
      floor(extract(epoch from (f.ended_at - f.started_at)))::integer - coalesce(f.paused_seconds, 0) as seconds
    from public.fm_focus_sessions f
    where f.user_id = (select auth.uid()) and f.node_id is not null and f.ended_at is not null
      and f.end_reason is distinct from 'abandoned'
  ), actuals as (
    select node_id, sum(seconds) as seconds from measured where seconds >= 60 group by node_id
  )
  select t.kind, n.minutes, a.seconds
  from actuals a
    join public.fm_task_nodes n on n.id = a.node_id
    join public.fm_tasks t on t.id = n.task_id
  where t.kind is not null and n.done_at is not null and n.minutes_source in ('table', 'llm')
    and n.id <> all (coalesce(t.completed_step_ids, '{}'))
  order by n.done_at desc, n.id
  limit 200;
$$;

revoke all on function public.fm_action_actuals() from public, anon;
grant execute on function public.fm_action_actuals() to authenticated;

commit;
