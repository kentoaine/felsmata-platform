begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create table public.fm_task_start_days (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task_id uuid not null references public.fm_tasks(id) on delete cascade,
  plan_date date not null,
  task_updated_at timestamptz not null,
  start_by date,
  start_state text not null check (start_state in ('ahead', 'today', 'started', 'unknown')),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, task_id, plan_date),
  check (case start_state
    when 'today' then start_by is not null and start_by = plan_date
    when 'ahead' then start_by is not null and start_by > plan_date
    else start_by is null end)
);
create index fm_task_start_days_task on public.fm_task_start_days(task_id);
alter table public.fm_task_start_days enable row level security;
revoke all on public.fm_task_start_days from public, anon, authenticated;
grant select, insert, update on public.fm_task_start_days to authenticated;
create policy fm_task_start_days_own on public.fm_task_start_days for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (
    select from public.fm_tasks t where t.id = fm_task_start_days.task_id and t.user_id = (select auth.uid())
  ));

create or replace function public.fm_record_day_decision(
  p_plan_date date, p_now timestamptz, p_placements jsonb, p_assignments jsonb, p_outlooks jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_assignments is null then
    perform public.fm_record_placements(p_plan_date, p_now, p_placements);
  else
    perform public.fm_replace_day_assignments(p_plan_date, p_assignments, p_now, p_placements);
  end if;
  insert into public.fm_day_outlooks as o
    (task_id, plan_date, task_updated_at, remaining_actions, remaining_minutes, today_minutes, shortage_minutes, outlook, estimated)
    select t.id, p_plan_date, t.updated_at, x.remaining_actions, x.remaining_minutes, x.today_minutes, x.shortage_minutes, x.outlook, x.estimated
    from jsonb_to_recordset(p_outlooks) x(task_id uuid, task_updated_at timestamptz, remaining_actions int, remaining_minutes int,
      today_minutes int, shortage_minutes int, outlook text, estimated boolean)
    join public.fm_tasks t on t.id = x.task_id and t.status = 'open' and t.due_at is not null
    where x.task_updated_at is null or x.task_updated_at = t.updated_at
    order by t.id for share of t
  on conflict (user_id, task_id) do update
    set plan_date = excluded.plan_date, task_updated_at = excluded.task_updated_at, remaining_actions = excluded.remaining_actions,
        remaining_minutes = excluded.remaining_minutes, today_minutes = excluded.today_minutes,
        shortage_minutes = excluded.shortage_minutes, outlook = excluded.outlook, estimated = excluded.estimated,
        updated_at = clock_timestamp()
    where o.plan_date <= excluded.plan_date and
      (o.plan_date, o.task_updated_at, o.remaining_actions, o.remaining_minutes, o.today_minutes, o.shortage_minutes, o.outlook, o.estimated)
      is distinct from (excluded.plan_date, excluded.task_updated_at, excluded.remaining_actions, excluded.remaining_minutes,
          excluded.today_minutes, excluded.shortage_minutes, excluded.outlook, excluded.estimated);

  delete from public.fm_day_outlooks o where o.user_id = (select auth.uid()) and o.plan_date <= p_plan_date
    and not exists (select from jsonb_to_recordset(p_outlooks) x(task_id uuid) where x.task_id = o.task_id);

  insert into public.fm_task_start_days as s (task_id, plan_date, task_updated_at, start_by, start_state)
    select o.task_id, o.plan_date, o.task_updated_at, x.start_by, coalesce(x.start_state, 'unknown')
    from jsonb_to_recordset(p_outlooks) x(task_id uuid, task_updated_at timestamptz, start_by date, start_state text)
    join public.fm_day_outlooks o on o.user_id = (select auth.uid()) and o.task_id = x.task_id and o.plan_date = p_plan_date
    join public.fm_tasks t on t.id = o.task_id and t.updated_at = o.task_updated_at
    where x.task_updated_at is null or x.task_updated_at = o.task_updated_at
    order by o.task_id
  on conflict (user_id, task_id, plan_date) do update
    set task_updated_at = excluded.task_updated_at, start_by = excluded.start_by, start_state = excluded.start_state,
        updated_at = clock_timestamp()
    where (s.task_updated_at, s.start_by, s.start_state)
      is distinct from (excluded.task_updated_at, excluded.start_by, excluded.start_state);
end
$$;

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
      select p.id, p.task_id, p.step_id, p.placed_at, p.planned_minutes, p.created_at, p.updated_at, p.outcome, s.title, s.done_at
      from public.fm_placements p left join public.fm_task_nodes s
        on s.id = p.step_id and s.task_id = p.task_id and s.user_id = u and s.is_action and s.archived_at is null
      where p.user_id = u and p.plan_date = today
    ), assignments as (
      select a.task_id, a.plan_date, a.minutes, a.actions, coalesce(a.action_count, 1 + (a.minutes - 1) / 25) action_count,
             a.status, a.updated_at
      from public.fm_day_assignments a
      where a.user_id = u and a.plan_date between today and today + p_days - 1
    ), work as (
      select t.id, count(*) actions, sum(greatest(5, (coalesce(s.minutes, 25) * (100 - s.progress_percent) + 99) / 100)) minutes,
             bool_or(s.minutes is null or s.minutes_source = 'default') estimated,
             (array_agg(n.id order by n.ordinal))[1] action_id, (array_agg(n.title order by n.ordinal))[1] step
      from tasks t cross join lateral fm_private.mcp_task_nodes(u, t.id) n
      join public.fm_task_nodes s on s.id = n.id and s.task_id = t.id and s.user_id = u
      where n.is_action and not n.done and (
        t.planned_day between today and today + p_days - 1 or t.due_day < today + p_days
        or exists (select from assignments a where a.task_id = t.id and a.status = 'active')
      )
      group by t.id
    ), upcoming as (
      select p.task_id, p.step_id, p.placed_at
      from placements p where p.outcome = 'pending' and p.done_at is null
      union all
      select a.task_id, s.action_id, s.starts_at
      from assignments a cross join lateral unnest(a.actions) s
      where a.status = 'active' and (a.plan_date > today or not exists (select from placements))
      union all
      select t.id, w.action_id, t.planned_at from tasks t join work w on w.id = t.id
      where t.planned_day between today and today + p_days - 1
        and not exists (select from assignments a where a.task_id = t.id and a.plan_date = t.planned_day
                        and a.status = 'active' and cardinality(a.actions) > 0)
        and not exists (select from placements p where p.task_id = t.id and p.outcome = 'pending')
    ), preparations as (
      select a.task_id, a.step_id, min(a.placed_at) starts, t.title, n.title step, n.prep_requested
      from upcoming a join tasks t on t.id = a.task_id and t.status = 'open'
      join public.fm_task_nodes n on n.id = a.step_id and n.task_id = t.id and n.user_id = u
      where fm_private.mcp_writes_context(g) and n.ai_assist = 'prep' and n.is_action
        and n.done_at is null and n.archived_at is null
        and a.placed_at < now() + interval '24 hours'
        and (a.placed_at >= now() or (n.prep_requested and fm_private.group_plan_day(a.placed_at) = today))
        and (not n.prep_requested or exists (
          select from public.fm_profiles where user_id = u and ai_consent_version in ('ai-v2','ai-v3') and ai_consent_at is not null
        ))
        and not exists (select from public.fm_task_preparations b where b.task_id = n.task_id and b.node_id = n.id)
      group by a.task_id, a.step_id, t.title, n.title, n.prep_requested
    ), items(task_id, id, section, changed, reason, detail) as (
      select p.task_id, p.id::text, 'timed', p.updated_at,
        case when p.outcome = 'done' or p.done_at is not null then 'completed'
             when p.outcome <> 'pending' or p.title is null then 'rescheduled' end,
        jsonb_build_object('start', p.placed_at, 'end', p.placed_at + make_interval(mins => p.planned_minutes), 'step', p.title)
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
        jsonb_build_object('date', a.plan_date, 'action_count', a.action_count,
                           'minutes', a.minutes, 'next_step', coalesce(n.title, w.step))
      from assignments a join tasks t on t.id = a.task_id
      left join work w on w.id = t.id
      left join public.fm_task_nodes n on n.id = (a.actions[1]).action_id and n.task_id = t.id and n.user_id = u
        and n.is_action and n.archived_at is null and n.done_at is null
      left join (select min(created_at) first_at from placements) f on a.plan_date = today
      union all
      select t.id, 'deadline:' || t.id, 'deadlines', greatest(t.updated_at, o.updated_at, s.updated_at), null,
        jsonb_build_object('remaining_actions', coalesce(o.remaining_actions, w.actions, 0),
                           'remaining_minutes', coalesce(o.remaining_minutes, w.minutes, 0), 'next_step', w.step,
                           'start_by', s.start_by, 'outlook', coalesce(o.outlook, 'unknown'), 'today_minutes', o.today_minutes,
                           'shortage_minutes', o.shortage_minutes, 'estimated', coalesce(o.estimated, w.estimated, false))
      from tasks t left join work w on w.id = t.id
      left join public.fm_day_outlooks o on o.user_id = u and o.task_id = t.id
        and o.plan_date = today and o.task_updated_at = t.updated_at
      left join public.fm_task_start_days s on s.user_id = o.user_id and s.task_id = o.task_id
        and s.plan_date = o.plan_date and s.task_updated_at = o.task_updated_at
      where t.due_day < today + p_days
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
      'preparations', (select coalesce(jsonb_agg(jsonb_build_object(
        'task_id', task_id, 'action_id', step_id, 'title', title, 'step', step, 'start', starts
      ) || case when prep_requested then '{"requested":true}'::jsonb else '{}'::jsonb end
        order by prep_requested desc, starts, step_id), '[]') from preparations),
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
