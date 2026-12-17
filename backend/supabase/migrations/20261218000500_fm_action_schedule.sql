begin;

create or replace function public.fm_replace_day_assignments(
  p_plan_date date, p_assignments jsonb, p_now timestamptz, p_placements jsonb
) returns void
language sql security invoker set search_path = '' as $$
  -- 当日の配置と同じ本人・計画日のロックを配分の置き換えまで保持する。
  select public.fm_record_placements(p_plan_date, p_now, p_placements);

  -- 分数だけの旧 API からも保存できる。個数が届いたときは互換列を個数から作る。
  insert into public.fm_day_assignments as a (task_id, plan_date, action_count, minutes)
    select t.id, x.plan_date, x.action_count, coalesce(x.action_count * 25, x.minutes)
    from jsonb_to_recordset(p_assignments) x(task_id uuid, plan_date date, action_count int, minutes int)
    join public.fm_tasks t on t.id = x.task_id and t.status = 'open'
    where x.plan_date > p_plan_date
    order by t.id, x.plan_date for share of t
  on conflict (user_id, task_id, plan_date) do update
    set status = 'active', action_count = excluded.action_count, minutes = excluded.minutes, updated_at = clock_timestamp()
    where a.status <> 'active' or a.minutes <> excluded.minutes or a.action_count is distinct from excluded.action_count;

  update public.fm_day_assignments a set status = 'dropped', updated_at = clock_timestamp()
  where a.user_id = (select auth.uid()) and a.status = 'active' and a.plan_date > p_plan_date
    and not exists (select 1 from jsonb_to_recordset(p_assignments) x(task_id uuid, plan_date date)
                    where x.task_id = a.task_id and x.plan_date = a.plan_date);
  delete from public.fm_day_assignments where user_id = (select auth.uid())
    and (plan_date < p_plan_date or (status = 'dropped' and updated_at < now() - interval '14 days'));
$$;

-- 同意されたゴールと行動だけを、タイムラインと同じ深さ優先で読む。
create function fm_private.mcp_task_nodes(p_user uuid, p_task uuid)
returns table (
  id uuid, parent_id uuid, title text, done_criteria text, is_action boolean, "position" int, done boolean, ordinal bigint
) language sql stable security invoker set search_path = '' as $$
  with recursive tree as (
    select n.id, n.parent_id, n.title, n.done_criteria, n.is_action, n.position, n.done_at is not null as done
    from public.fm_task_nodes n
    where n.user_id = p_user and n.task_id = p_task and n.parent_id is null and n.archived_at is null
    union all
    select n.id, n.parent_id, n.title, n.done_criteria, n.is_action, n.position, n.done_at is not null
    from tree p join public.fm_task_nodes n on n.parent_id = p.id
    where n.user_id = p_user and n.task_id = p_task and n.archived_at is null and not p.is_action
  ) search depth first by position, id set path
  select t.id, t.parent_id, t.title, t.done_criteria, t.is_action, t.position, t.done, row_number() over (order by t.path)
  from tree t;
$$;
revoke all on function fm_private.mcp_task_nodes(uuid, uuid) from public, anon, authenticated;

create or replace function public.fm_mcp_tasks(p_token_hash text, p_updated_since timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
begin
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'title', t.title, 'goal', t.goal, 'due_at', t.due_at, 'planned_at', t.planned_at, 'updated_at', t.updated_at,
    'steps', tree.steps, 'nodes', tree.nodes
  ) order by t.due_at nulls last, t.id), '[]')
  from public.fm_tasks t cross join lateral (
    select coalesce(jsonb_agg(jsonb_build_object('title', n.title, 'minutes', 25, 'done', n.done)
              order by n.ordinal) filter (where n.is_action), '[]') steps,
           coalesce(jsonb_agg(jsonb_build_object(
             'id', n.id, 'parent_id', n.parent_id, 'title', n.title, 'done_criteria', n.done_criteria,
             'is_action', n.is_action, 'position', n.position, 'done', n.done
           ) order by n.ordinal), '[]') nodes
    from fm_private.mcp_task_nodes(u, t.id) n
  ) tree
  where t.user_id = u and t.status = 'open' and (p_updated_since is null or t.updated_at > p_updated_since));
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
      select p.id, p.task_id, p.placed_at, p.created_at, p.updated_at, p.outcome, s.title, s.done_at
      from public.fm_placements p left join public.fm_task_nodes s
        on s.id = p.step_id and s.task_id = p.task_id and s.user_id = u and s.is_action and s.archived_at is null
      where p.user_id = u and p.plan_date = today
    ), assignments as (
      -- 移行前の割り当てにだけ、端数を切り上げた集中枠の数を使う。
      select a.task_id, a.plan_date, coalesce(a.action_count, 1 + (a.minutes - 1) / 25) action_count,
             a.status, a.updated_at
      from public.fm_day_assignments a
      where a.user_id = u and a.plan_date between today and today + p_days - 1
    ), work as (
      select t.id, count(*) actions, (array_agg(n.title order by n.ordinal))[1] step
      from tasks t cross join lateral fm_private.mcp_task_nodes(u, t.id) n
      where n.is_action and not n.done and (
        t.planned_day between today and today + p_days - 1 or t.due_day between today and today + p_days - 1
        or exists (select from assignments a where a.task_id = t.id and a.status = 'active')
      )
      group by t.id
    ), items(task_id, id, section, changed, reason, detail) as (
      select p.task_id, p.id::text, 'timed', p.updated_at,
        case when p.outcome = 'done' or p.done_at is not null then 'completed'
             when p.outcome <> 'pending' or p.title is null then 'rescheduled' end,
        jsonb_build_object('start', p.placed_at, 'end', p.placed_at + interval '25 minutes', 'step', p.title)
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
                           'minutes', a.action_count * 25, 'next_step', w.step)
      from assignments a join tasks t on t.id = a.task_id
      left join work w on w.id = t.id
      left join (select min(created_at) first_at from placements) f on a.plan_date = today
      union all
      select t.id, 'deadline:' || t.id, 'deadlines', t.updated_at, null,
        jsonb_build_object('remaining_actions', coalesce(w.actions, 0),
                           'remaining_minutes', coalesce(w.actions, 0) * 25, 'next_step', w.step)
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
