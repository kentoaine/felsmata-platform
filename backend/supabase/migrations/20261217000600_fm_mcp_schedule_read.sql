begin;

alter table public.fm_mcp_grants add column last_schedule_read_at timestamptz;

create or replace function public.fm_mcp_schedule(p_token_hash text, p_days int default 7, p_updated_since timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  u uuid := g.user_id;
  today date := fm_private.group_plan_day(now());
  cursor_time timestamptz;
  result jsonb;
begin
  if p_days is null or p_days not between 1 and 14 then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock_shared(hashtext(u::text), today - date '2000-01-01');
  cursor_time := clock_timestamp();
  result := (
    with tasks as (
      select t.id, t.status, t.title, t.goal, t.updated_at, t.planned_at, t.due_at,
             fm_private.group_plan_day(t.planned_at) planned_day, fm_private.group_plan_day(t.due_at) due_day
      from public.fm_tasks t where t.user_id = u and (t.status = 'open' or (t.status = 'done' and t.updated_at > p_updated_since))
    ), placements as (
      select p.id, p.task_id, p.placed_at, p.created_at, p.updated_at, p.outcome, s.title, s.minutes, s.done_at
      from public.fm_placements p left join public.fm_task_steps s
        on s.id = p.step_id and s.task_id = p.task_id and s.user_id = u
      where p.user_id = u and p.plan_date = today
    ), assignments as (
      select a.task_id, a.plan_date, a.minutes, a.status, a.updated_at
      from public.fm_day_assignments a
      where a.user_id = u and a.plan_date between today and today + p_days - 1
    ), work as (
      select t.id, sum(s.minutes) minutes, (array_agg(s.title order by s.position, s.id))[1] step
      from tasks t join public.fm_task_steps s on s.task_id = t.id and s.user_id = u and s.done_at is null
      where t.planned_day between today and today + p_days - 1 or t.due_day between today and today + p_days - 1
         or exists (select from assignments a where a.task_id = t.id and a.status = 'active')
      group by t.id
    ), items(task_id, id, section, changed, reason, detail) as (
      select p.task_id, p.id::text, 'timed', p.updated_at,
        case when p.outcome = 'done' or p.done_at is not null then 'completed'
             when p.outcome <> 'pending' or p.title is null then 'rescheduled' end,
        jsonb_build_object('start', p.placed_at, 'end', p.placed_at + make_interval(mins => p.minutes), 'step', p.title)
      from placements p
      union all
      select t.id, 'planned:' || t.id, 'timed', coalesce(f.first_at, t.updated_at),
        case when f.first_at is not null then 'rescheduled' end,
        jsonb_build_object('start', t.planned_at, 'end', null, 'step', w.step)
      from tasks t left join work w on w.id = t.id
      left join lateral (select min(created_at) first_at from placements where task_id = t.id) f on t.planned_day = today
      where t.planned_day between today and today + p_days - 1
      union all
      select t.id, t.id || ':' || a.plan_date, 'by_day',
        case when a.status = 'dropped' then a.updated_at when f.first_at is not null then f.first_at
             else greatest(a.updated_at, t.updated_at) end,
        case when a.status = 'dropped' or f.first_at is not null or t.planned_day = a.plan_date then 'rescheduled' end,
        jsonb_build_object('date', a.plan_date, 'minutes', a.minutes, 'next_step', w.step)
      from assignments a join tasks t on t.id = a.task_id
      left join work w on w.id = t.id
      left join (select min(created_at) first_at from placements) f on a.plan_date = today
      union all
      select t.id, 'deadline:' || t.id, 'deadlines', t.updated_at, null,
        jsonb_build_object('remaining_minutes', coalesce(w.minutes, 25), 'next_step', w.step)
      from tasks t left join work w on w.id = t.id where t.due_day between today and today + p_days - 1
    ), changes as (
      select i.task_id, i.id, i.section,
        case when i.reason = 'rescheduled' then i.changed else greatest(i.changed, t.updated_at) end updated_at,
        case when t.status = 'done' then 'completed' else i.reason end reason,
        i.detail || jsonb_build_object('title', t.title, 'goal', t.goal, 'due_at', t.due_at) detail
      from items i join tasks t on t.id = i.task_id
      union all
      select r.task_id, r.id, null, max(r.updated_at), 'rescheduled', null
      from fm_private.schedule_removals r where r.user_id = u and r.updated_at > p_updated_since
        and r.plan_date between today and today + p_days - 1 and not exists (select 1 from items i where i.id = r.id)
      group by r.task_id, r.id
    ), results as (
      select case when reason is null then section else 'removed' end bucket,
        jsonb_build_object('id', id, 'task_id', task_id, 'updated_at', updated_at) ||
          case when reason is null then detail else jsonb_build_object('reason', reason) end item
      from changes where (p_updated_since is null and reason is null) or updated_at > p_updated_since
    )
    select jsonb_build_object('server_time', cursor_time, 'plan_date', today,
      'computed_at', (select schedule_computed_at from public.fm_profiles where user_id = u),
      'timed', coalesce(jsonb_agg(item order by item->>'start', item->>'id') filter (where bucket = 'timed'), '[]'),
      'by_day', coalesce(jsonb_agg(item order by item->>'date', item->>'id') filter (where bucket = 'by_day'), '[]'),
      'deadlines', coalesce(jsonb_agg(item order by item->>'due_at', item->>'id') filter (where bucket = 'deadlines'), '[]'),
      'removed', coalesce(jsonb_agg(item order by item->>'id') filter (where bucket = 'removed'), '[]'))
    from results
  );

  update public.fm_mcp_grants set last_schedule_read_at = greatest(last_schedule_read_at, cursor_time)
    where id = g.id and revoked_at is null;
  if not found then raise exception 'invalid mcp token' using errcode = '28000'; end if;
  return result;
end
$$;

commit;
